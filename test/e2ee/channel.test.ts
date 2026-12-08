import { createHash, createHmac, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RawHttpRequestOptions } from '../../src/core/transport/http-transport.js';
import type { RawWireResponse } from '../../src/core/protocol/response-parser.js';
import {
  DEFAULT_E2EE_PROFILE,
  DeviceKeyStore,
  E2EESocket,
  KEEPALIVE_FRAME,
  NoiseFrameReader,
  computeParticipantHash,
  createE2EEChannel,
  encodeNode,
  encodeNoiseFrame,
  findChildNode,
  generateX25519KeyPair,
  loadDefaultWebSocketFactory,
  marshalNode,
  performNoiseServerHandshake,
  unmarshalNode,
  type BinaryNode,
  type NoiseCipher,
  type SignalBackend,
  type WebSocketFactory,
  type WebSocketLike,
} from '../../src/e2ee/index.js';

afterEach(() => {
  vi.useRealTimers();
});

function createFakeSignalBackend(): SignalBackend {
  const pubFromPriv = (priv: Buffer): Buffer =>
    Buffer.concat([Buffer.from([0x05]), createHash('sha256').update(priv).digest()]);
  const sign = (priv: Buffer, msg: Buffer): Buffer => {
    const pub = pubFromPriv(priv);
    const a = createHmac('sha256', pub).update(msg).digest();
    const b = createHmac('sha256', pub).update(a).digest();
    return Buffer.concat([a, b]);
  };
  return {
    generateKeyPair() {
      const privKey = randomBytes(32);
      return { privKey, pubKey: pubFromPriv(privKey) };
    },
    getPublicFromPrivateKey: pubFromPriv,
    calculateSignature: sign,
    verifySignature(pubKey, msg, sig) {
      const a = createHmac('sha256', pubKey).update(msg).digest();
      const b = createHmac('sha256', pubKey).update(a).digest();
      return sig.equals(Buffer.concat([a, b]));
    },
    deserializeSession(serialized) {
      return { haveOpenSession: () => serialized !== null, serialize: () => serialized };
    },
    async initOutgoingSession(store, address, bundle) {
      const key = `${address.name}.${address.deviceId}`;
      await store.storeSession(key, {
        haveOpenSession: () => true,
        serialize: () => ({ regId: bundle.registrationId }),
      });
      store.setPeerIdentity(key, Buffer.from(bundle.identityKey).toString('base64'));
    },
    async encryptMessage(_store, address, plaintext) {
      return {
        type: 'pkmsg',
        ciphertext: Buffer.concat([Buffer.from(`${address.name}:${address.deviceId}:`), plaintext]),
      };
    },
  };
}

interface MockServerConnection {
  readonly rawSentByClient: Buffer[];
  readonly receivedNodes: BinaryNode[];
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  sendNode(node: BinaryNode): void;
  close(): void;
}

function createNoiseWebSocketServer(
  onConnect: (conn: MockServerConnection) => void,
  onNode: (node: BinaryNode, conn: MockServerConnection) => void,
): { readonly factory: WebSocketFactory; readonly connections: MockServerConnection[] } {
  const serverStatic = generateX25519KeyPair();
  const connections: MockServerConnection[] = [];

  const factory: WebSocketFactory = (url, options) => {
    const emitter = new EventEmitter();
    const queue: Buffer[] = [];
    let queuedBytes = 0;
    let waiting: { readonly len: number; readonly resolve: (data: Buffer) => void } | null = null;
    let sendCipher: NoiseCipher | null = null;
    let recvCipher: NoiseCipher | null = null;
    const reader = new NoiseFrameReader();
    const rawSentByClient: Buffer[] = [];
    const receivedNodes: BinaryNode[] = [];
    let readyState = 1;

    const drain = (len: number): Buffer => {
      const out = Buffer.alloc(len);
      let offset = 0;
      while (offset < len && queue.length > 0) {
        const head = queue[0];
        if (head === undefined) break;
        const take = Math.min(head.length, len - offset);
        head.copy(out, offset, 0, take);
        offset += take;
        if (take === head.length) queue.shift();
        else queue[0] = head.subarray(take);
      }
      queuedBytes -= len;
      return out;
    };

    const conn: MockServerConnection = {
      rawSentByClient,
      receivedNodes,
      url,
      headers: options.headers,
      sendNode(node) {
        if (sendCipher === null || readyState !== 1) return;
        const encrypted = sendCipher.encrypt(marshalNode(node));
        emitter.emit('message', encodeNoiseFrame(encrypted));
      },
      close() {
        if (readyState === 3) return;
        readyState = 3;
        emitter.emit('close', 1000, 'closed');
      },
    };
    connections.push(conn);

    const ws: WebSocketLike = {
      get readyState() { return readyState; },
      send(data: Buffer) {
        rawSentByClient.push(Buffer.from(data));
        if (recvCipher !== null) {
          for (const frame of reader.push(data)) {
            const plain = recvCipher.decrypt(frame);
            const node = unmarshalNode(plain);
            receivedNodes.push(node);
            onNode(node, conn);
          }
          return;
        }
        queue.push(Buffer.from(data));
        queuedBytes += data.length;
        if (waiting !== null && queuedBytes >= waiting.len) {
          const current = waiting;
          waiting = null;
          current.resolve(drain(current.len));
        }
      },
      close() { conn.close(); },
      on(event: string, listener: (...args: unknown[]) => void) {
        emitter.on(event, listener);
        return ws;
      },
      removeAllListeners() {
        emitter.removeAllListeners();
        return ws;
      },
    };

    queueMicrotask(() => {
      if (readyState !== 1) return;
      emitter.emit('open');
      void performNoiseServerHandshake(
        {
          send: (bytes) => {
            if (readyState === 1) emitter.emit('message', bytes);
          },
          readExact: (len) => {
            if (queuedBytes >= len) return Promise.resolve(drain(len));
            return new Promise((resolve) => { waiting = { len, resolve }; });
          },
        },
        { serverStaticPrivateKey: serverStatic.privateKey, serverCertificate: Buffer.from('srv-cert') },
      ).then((session) => {
        sendCipher = session.sendCipher;
        recvCipher = session.recvCipher;
        if (queuedBytes > 0) {
          for (const frame of reader.push(drain(queuedBytes))) {
            const plain = recvCipher.decrypt(frame);
            const node = unmarshalNode(plain);
            receivedNodes.push(node);
            onNode(node, conn);
          }
        }
        onConnect(conn);
      }).catch(() => undefined);
    });

    return ws;
  };

  return { factory, connections };
}

describe('E2EESocket and lazy ws loader', () => {
  it('throws MetaGraphError validation error when optional ws module is missing', async () => {
    await expect(loadDefaultWebSocketFactory('nonexistent-ws-module-for-test')).rejects.toMatchObject({
      category: 'validation',
    });
  });

  it('completes Noise XX handshake, exchanges frames, and emits 15s keepalive until closed', async () => {
    vi.useFakeTimers();
    const clientKeys = generateX25519KeyPair();
    const { factory, connections } = createNoiseWebSocketServer(
      () => undefined,
      (node, conn) => {
        if (node.tag === 'presence') conn.sendNode({ tag: 'success', attrs: {} });
      },
    );

    const socket = new E2EESocket({
      url: DEFAULT_E2EE_PROFILE.socketUrl,
      origin: DEFAULT_E2EE_PROFILE.origin,
      webSocketFactory: factory,
      keepaliveIntervalMs: 15_000,
    });
    const received: string[] = [];
    socket.on('frame', (frame: Buffer) => received.push(unmarshalNode(frame).tag));

    await socket.connect({
      noisePrivateKey: clientKeys.privateKey,
      clientPayload: Buffer.from('hello-client'),
      cookie: 'session_uid=10042',
    });
    expect(connections[0]?.url).toContain('cid=client-');
    expect(connections[0]?.headers['Cookie']).toBe('session_uid=10042');

    await socket.sendFrame(marshalNode(encodeNode('presence', { type: 'available' })));
    await Promise.resolve();
    await Promise.resolve();
    expect(received).toEqual(['success']);

    const beforeKeepalive = connections[0]?.rawSentByClient.filter((b) => b.equals(KEEPALIVE_FRAME)).length ?? 0;
    await vi.advanceTimersByTimeAsync(15_000);
    const afterOne = connections[0]?.rawSentByClient.filter((b) => b.equals(KEEPALIVE_FRAME)).length ?? 0;
    expect(afterOne).toBe(beforeKeepalive + 1);

    socket.close();
    await vi.advanceTimersByTimeAsync(45_000);
    const afterClose = connections[0]?.rawSentByClient.filter((b) => b.equals(KEEPALIVE_FRAME)).length ?? 0;
    expect(afterClose).toBe(afterOne);
  });

  it('closes late WebSocket on abort during async factory and stops multi-frame loop when listener closes socket', async () => {
    const controller = new AbortController();
    let closedLateWs = false;
    let resolveFactory: ((ws: WebSocketLike) => void) | null = null;
    const lateWs: WebSocketLike = {
      readyState: 1,
      send() {},
      close() { closedLateWs = true; },
      on() { return lateWs; },
    };
    const abortSock = new E2EESocket({
      webSocketFactory: () => new Promise<WebSocketLike>((resolve) => { resolveFactory = resolve; }),
    });
    const keys = generateX25519KeyPair();
    const pending = abortSock.connect({ noisePrivateKey: keys.privateKey, clientPayload: Buffer.from('x'), signal: controller.signal });
    controller.abort();
    (resolveFactory as ((ws: WebSocketLike) => void) | null)?.(lateWs);
    await expect(pending).rejects.toMatchObject({ category: 'aborted' });
    expect(closedLateWs).toBe(true);

    const serverStatic = generateX25519KeyPair();
    const emitter = new EventEmitter();
    const queue: Buffer[] = [];
    let queued = 0;
    let waiter: { readonly len: number; readonly resolve: (b: Buffer) => void } | null = null;
    let readyState = 1;
    const drain = (len: number): Buffer => {
      const out = Buffer.alloc(len);
      let off = 0;
      while (off < len && queue.length > 0) {
        const h = queue[0];
        if (!h) break;
        const n = Math.min(h.length, len - off);
        h.copy(out, off, 0, n);
        off += n;
        if (n === h.length) queue.shift(); else queue[0] = h.subarray(n);
      }
      queued -= len;
      return out;
    };
    const errors: Error[] = [];
    const seen: string[] = [];
    const multiSock = new E2EESocket({
      keepaliveIntervalMs: 0,
      webSocketFactory: () => {
        const ws: WebSocketLike = {
          get readyState() { return readyState; },
          send(d: Buffer) {
            queue.push(Buffer.from(d));
            queued += d.length;
            if (waiter && queued >= waiter.len) { const w = waiter; waiter = null; w.resolve(drain(w.len)); }
          },
          close() { readyState = 3; },
          on(ev: string, fn: (...a: unknown[]) => void) { emitter.on(ev, fn); return ws; },
          removeAllListeners() { emitter.removeAllListeners(); return ws; },
        };
        queueMicrotask(() => {
          emitter.emit('open');
          void performNoiseServerHandshake(
            { send: (b) => emitter.emit('message', b), readExact: (l) => queued >= l ? Promise.resolve(drain(l)) : new Promise((r) => { waiter = { len: l, resolve: r }; }) },
            { serverStaticPrivateKey: serverStatic.privateKey, serverCertificate: Buffer.from('c') },
          ).then((s) => {
            const combined = Buffer.concat([
              encodeNoiseFrame(s.sendCipher.encrypt(marshalNode({ tag: 'success', attrs: {} }))),
              encodeNoiseFrame(s.sendCipher.encrypt(marshalNode({ tag: 'presence', attrs: {} }))),
            ]);
            emitter.emit('message', combined);
          });
        });
        return ws;
      },
    });
    multiSock.on('error', (err: Error) => errors.push(err));
    multiSock.on('frame', (frame: Buffer) => {
      seen.push(unmarshalNode(frame).tag);
      multiSock.close();
    });
    await multiSock.connect({ noisePrivateKey: keys.privateKey, clientPayload: Buffer.from('hi') });
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(['success']);
    expect(errors).toEqual([]);
  });
});

describe('E2EEChannel lifecycle, messaging, media, 415 recovery, and retry receipts', () => {
  function createPeerFixture(backend: SignalBackend, regId: number) {
    const idPair = backend.generateKeyPair();
    const spkPair = backend.generateKeyPair();
    const spkSig = backend.calculateSignature(idPair.privKey, spkPair.pubKey);
    const regBuf = Buffer.alloc(4);
    regBuf.writeUInt32BE(regId, 0);
    return { idPair, spkPair, spkSig, regBuf, regId };
  }

  it('registers device, handshakes, retries once on 415 preserving keys, primes, and syncs prekeys', async () => {
    const backend = createFakeSignalBackend();
    const store = DeviceKeyStore.createInMemory(backend);
    store.setAssignedIdentity('10042', 5);
    const originalIdentityPub = store.getIdentityPublicKey();
    let regCalls = 0;
    let attempt = 0;

    const requestRaw = vi.fn(async (opts: RawHttpRequestOptions): Promise<RawWireResponse> => {
      if (opts.url.endsWith(DEFAULT_E2EE_PROFILE.icdcPath)) {
        return { status: 200, body: JSON.stringify({ status: 'ok', icdc_seq: 1, device_identities: [] }) };
      }
      regCalls += 1;
      return { status: 200, body: JSON.stringify({ assigned_device_id: 9 }) };
    });

    const { factory, connections } = createNoiseWebSocketServer(
      (conn) => {
        attempt += 1;
        if (attempt === 1) {
          conn.sendNode({ tag: 'failure', attrs: { reason: '415' } });
          return;
        }
        conn.sendNode({ tag: 'success', attrs: {} });
      },
      (node, conn) => {
        if (node.tag === 'iq' && node.attrs['xmlns'] === 'encrypt' && findChildNode(node, 'count')) {
          conn.sendNode({ tag: 'iq', attrs: { id: node.attrs['id'] ?? '', type: 'result', value: '0' } });
        }
      },
    );

    const channel = createE2EEChannel({
      httpTransport: { requestRaw },
      webSocketFactory: factory,
      signalBackend: backend,
      store,
      keepaliveIntervalMs: 60_000,
    });

    const selfJid = await channel.connect({ userId: '10042', catToken: 'cat-xyz' });
    expect(selfJid).toBe('10042.9@chat.invalid');
    expect(regCalls).toBe(1);
    expect(store.getIdentityPublicKey().equals(originalIdentityPub)).toBe(true);

    const tags = connections[1]?.receivedNodes.map((n) => n.tag) ?? [];
    expect(tags).toContain('presence');
    expect(tags).toContain('ib');
    const uploadedPreKeys = connections[1]?.receivedNodes.some(
      (n) => n.tag === 'iq' && n.attrs['type'] === 'set' && n.attrs['xmlns'] === 'encrypt',
    );
    expect(uploadedPreKeys).toBe(true);
    await channel.disconnect();
    expect(channel.isConnected).toBe(false);
  });

  it('sends text, media with 401 refresh, chat state, and handles retry receipts safely', async () => {
    const backend = createFakeSignalBackend();
    const store = DeviceKeyStore.createInMemory(backend);
    store.setAssignedIdentity('10042', 1);
    const peerDevice = createPeerFixture(backend, 808);
    const companionDevice = createPeerFixture(backend, 909);
    const allTargets = ['20099.2@chat.invalid', '10042.3@chat.invalid'];
    const expectedPhash = computeParticipantHash(allTargets);
    let mediaConnCalls = 0;
    let uploadCalls = 0;
    const sentMessages: BinaryNode[] = [];

    const requestRaw = vi.fn(async (): Promise<RawWireResponse> => {
      uploadCalls += 1;
      if (uploadCalls === 1) return { status: 401, body: 'expired' };
      return { status: 200, body: JSON.stringify({ direct_path: '/v/media.enc', object_id: 'obj-1' }) };
    });

    const { factory, connections } = createNoiseWebSocketServer(
      (conn) => conn.sendNode({ tag: 'success', attrs: {} }),
      (node, conn) => {
        const id = node.attrs['id'] ?? '';
        if (node.tag === 'iq' && node.attrs['xmlns'] === 'encrypt' && findChildNode(node, 'count')) {
          conn.sendNode({ tag: 'iq', attrs: { id, type: 'result', value: '50' } });
          return;
        }
        if (node.tag === 'iq' && node.attrs['xmlns'] === DEFAULT_E2EE_PROFILE.deviceListXmlns) {
          conn.sendNode({
            tag: 'iq',
            attrs: { id, type: 'result' },
            content: [{
              tag: 'users',
              attrs: {},
              content: [
                { tag: 'user', attrs: { jid: '20099.0@chat.invalid' }, content: [{ tag: 'devices', attrs: {}, content: [{ tag: 'device', attrs: { id: '2' } }] }] },
                { tag: 'user', attrs: { jid: '10042.0@chat.invalid' }, content: [{ tag: 'devices', attrs: {}, content: [{ tag: 'device', attrs: { id: '1' } }, { tag: 'device', attrs: { id: '3' } }] }] },
              ],
            }],
          });
          return;
        }
        if (node.tag === 'iq' && node.attrs['xmlns'] === 'encrypt' && findChildNode(node, 'key')) {
          const userJid = findChildNode(findChildNode(node, 'key'), 'user')?.attrs['jid'] ?? '';
          const fixture = userJid === '20099.2@chat.invalid' ? peerDevice : companionDevice;
          conn.sendNode({
            tag: 'iq',
            attrs: { id, type: 'result' },
            content: [{
              tag: 'list',
              attrs: {},
              content: [{
                tag: 'user',
                attrs: { jid: userJid },
                content: [
                  { tag: 'registration', attrs: {}, content: fixture.regBuf },
                  { tag: 'identity', attrs: {}, content: fixture.idPair.pubKey.subarray(1) },
                  { tag: 'skey', attrs: {}, content: [
                    { tag: 'id', attrs: {}, content: Buffer.from([0, 0, 1]) },
                    { tag: 'value', attrs: {}, content: fixture.spkPair.pubKey.subarray(1) },
                    { tag: 'signature', attrs: {}, content: fixture.spkSig },
                  ] },
                ],
              }],
            }],
          });
          return;
        }
        if (node.tag === 'iq' && node.attrs['xmlns'] === 'w:m') {
          mediaConnCalls += 1;
          conn.sendNode({
            tag: 'iq',
            attrs: { id, type: 'result' },
            content: [{
              tag: 'media_conn',
              attrs: { auth: `tok-${mediaConnCalls}`, ttl: '3600', auth_ttl: '3600' },
              content: [{ tag: 'host', attrs: { hostname: 'cdn.example.invalid' } }],
            }],
          });
          return;
        }
        if (node.tag === 'message') {
          sentMessages.push(node);
          if (findChildNode(node, 'participants') !== undefined) {
            conn.sendNode({ tag: 'ack', attrs: { id, class: 'message', phash: expectedPhash } });
          }
        }
      },
    );

    const channel = createE2EEChannel({
      httpTransport: { requestRaw },
      webSocketFactory: factory,
      signalBackend: backend,
      store,
      keepaliveIntervalMs: 60_000,
    });
    await channel.connect({ userId: '10042', catToken: 'cat-1' });

    const textResult = await channel.sendText('20099', 'hello peer');
    expect(textResult.coverage).toBe('complete');
    expect(textResult.submission).toBe('accepted');
    expect(textResult.fanout.recipient.encryptedDeviceJids).toEqual(['20099.2@chat.invalid']);
    expect(textResult.fanout.senderSync.encryptedDeviceJids).toEqual(['10042.3@chat.invalid']);

    await channel.handleReceipt({
      tag: 'receipt',
      attrs: { id: textResult.messageId, from: '20099.2@chat.invalid', type: 'retry' },
      content: [
        { tag: 'retry', attrs: { id: textResult.messageId, v: '1', count: '1' } },
        { tag: 'registration', attrs: {}, content: peerDevice.regBuf },
      ],
    });
    expect(sentMessages.some((m) => m.attrs['to'] === '20099.2@chat.invalid' && m.attrs['id'] === textResult.messageId)).toBe(true);

    const countAfterRetry = sentMessages.length;
    await channel.handleReceipt({
      tag: 'receipt',
      attrs: { id: textResult.messageId, from: '20099.2@chat.invalid', type: 'retry' },
      content: [
        { tag: 'retry', attrs: { id: textResult.messageId, v: '1', count: '1' } },
        { tag: 'registration', attrs: {}, content: peerDevice.regBuf },
      ],
    });
    expect(sentMessages.length).toBe(countAfterRetry);

    const mediaResult = await channel.sendMedia('20099', Buffer.from('png-bytes'), 'pic.png', { caption: 'hi' });
    expect(mediaResult.directPath).toBe('/v/media.enc');
    expect(mediaConnCalls).toBe(2);
    expect(uploadCalls).toBe(2);

    await channel.sendChatState('20099', 'composing');
    expect(connections[0]?.receivedNodes.some((n) => n.tag === 'chatstate')).toBe(true);

    connections[0]?.sendNode({ tag: 'iq', attrs: { id: 'srv-ping', from: 'svc.chat.invalid', type: 'get', xmlns: 'urn:xmpp:ping' } });
    await Promise.resolve();
    expect(connections[0]?.receivedNodes.some((n) => n.tag === 'iq' && n.attrs['id'] === 'srv-ping' && n.attrs['type'] === 'result')).toBe(true);

    const wrongReg = Buffer.from([0, 0, 0, 1]);
    await expect(
      channel.handleReceipt({
        tag: 'receipt',
        attrs: { id: textResult.messageId, from: '20099.2@chat.invalid', type: 'retry' },
        content: [
          { tag: 'retry', attrs: { id: textResult.messageId, v: '1', count: '2' } },
          { tag: 'registration', attrs: {}, content: wrongReg },
        ],
      }),
    ).rejects.toThrow(/registration/i);

    await channel.handleReceipt({
      tag: 'receipt',
      attrs: { id: mediaResult.messageId, from: '20099.2@chat.invalid', type: 'delivery' },
    });
    const beforeDeliveredRetry = sentMessages.length;
    await channel.handleReceipt({
      tag: 'receipt',
      attrs: { id: mediaResult.messageId, from: '20099.2@chat.invalid', type: 'retry' },
      content: [
        { tag: 'retry', attrs: { id: mediaResult.messageId, v: '1', count: '1' } },
        { tag: 'registration', attrs: {}, content: peerDevice.regBuf },
      ],
    });
    expect(sentMessages.length).toBe(beforeDeliveredRetry);

    await channel.disconnect();
  });

  it('caps 415 recovery to one refresh attempt and reports unknown coverage on phash mismatch', async () => {
    const backend = createFakeSignalBackend();
    const store = DeviceKeyStore.createInMemory(backend);
    store.setAssignedIdentity('10042', 5);
    let regCalls = 0;

    const requestRaw = vi.fn(async (opts: RawHttpRequestOptions): Promise<RawWireResponse> => {
      if (opts.url.endsWith(DEFAULT_E2EE_PROFILE.icdcPath)) {
        return { status: 200, body: JSON.stringify({ status: 'ok', icdc_seq: 1, device_identities: [] }) };
      }
      regCalls += 1;
      return { status: 200, body: JSON.stringify({ assigned_device_id: 6 }) };
    });

    const always415 = createNoiseWebSocketServer(
      (conn) => conn.sendNode({ tag: 'failure', attrs: { reason: '415' } }),
      () => undefined,
    );
    const failing = createE2EEChannel({
      httpTransport: { requestRaw },
      webSocketFactory: always415.factory,
      signalBackend: backend,
      store,
    });
    await expect(failing.connect({ userId: '10042', catToken: 'cat-1' })).rejects.toThrow(/415/);
    expect(regCalls).toBe(1);
    expect(always415.connections).toHaveLength(2);

    const peer = createPeerFixture(backend, 303);
    let failAck = false;
    const mismatchServer = createNoiseWebSocketServer(
      (conn) => conn.sendNode({ tag: 'success', attrs: {} }),
      (node, conn) => {
        const id = node.attrs['id'] ?? '';
        if (node.tag === 'iq' && findChildNode(node, 'count')) {
          conn.sendNode({ tag: 'iq', attrs: { id, type: 'result', value: '50' } });
        } else if (node.tag === 'iq' && node.attrs['xmlns'] === DEFAULT_E2EE_PROFILE.deviceListXmlns) {
          conn.sendNode({
            tag: 'iq',
            attrs: { id, type: 'result' },
            content: [{ tag: 'users', attrs: {}, content: [
              { tag: 'user', attrs: { jid: '30001.0@chat.invalid' }, content: [{ tag: 'devices', attrs: {}, content: [{ tag: 'device', attrs: { id: '1' } }] }] },
              { tag: 'user', attrs: { jid: '10042.0@chat.invalid' }, content: [{ tag: 'devices', attrs: {}, content: [{ tag: 'device', attrs: { id: '6' } }] }] },
            ] }],
          });
        } else if (node.tag === 'iq' && findChildNode(node, 'key')) {
          conn.sendNode({
            tag: 'iq',
            attrs: { id, type: 'result' },
            content: [{ tag: 'list', attrs: {}, content: [{ tag: 'user', attrs: { jid: '30001.1@chat.invalid' }, content: [
              { tag: 'registration', attrs: {}, content: peer.regBuf },
              { tag: 'identity', attrs: {}, content: peer.idPair.pubKey.subarray(1) },
              { tag: 'skey', attrs: {}, content: [
                { tag: 'id', attrs: {}, content: Buffer.from([0, 0, 1]) },
                { tag: 'value', attrs: {}, content: peer.spkPair.pubKey.subarray(1) },
                { tag: 'signature', attrs: {}, content: peer.spkSig },
              ] },
            ] }] }],
          });
        } else if (node.tag === 'message') {
          conn.sendNode({
            tag: 'ack',
            attrs: failAck ? { id, class: 'message', error: '400' } : { id, class: 'message', phash: '2:wrong' },
          });
        }
      },
    );

    const ok = createE2EEChannel({
      httpTransport: { requestRaw },
      webSocketFactory: mismatchServer.factory,
      signalBackend: backend,
      store,
      keepaliveIntervalMs: 60_000,
    });
    await ok.connect({ userId: '10042', catToken: 'cat-1' });
    expect((await ok.sendText('30001', 'test mismatch')).coverage).toBe('unknown');
    failAck = true;
    await expect(ok.sendText('30001', 'test rejected')).rejects.toThrow(/rejected/i);
    await ok.disconnect();
  });

  it('validates deviceId bounds, handles malformed reg JSON, child <count>, IQ timeout, empty fanout, and error teardown', async () => {
    const backend = createFakeSignalBackend();
    const invalidDeviceChannel = createE2EEChannel({
      signalBackend: backend,
      webSocketFactory: createNoiseWebSocketServer(() => undefined, () => undefined).factory,
    });
    await expect(
      invalidDeviceChannel.connect({ userId: '10042', catToken: 'tok', deviceId: 70_000 }),
    ).rejects.toMatchObject({ category: 'validation' });

    const badRegBodies = ['not-json', JSON.stringify({ assigned_device_id: '' }), JSON.stringify({ assigned_device_id: 70_000 })];
    for (const body of badRegBodies) {
      const requestRaw = vi.fn(async (opts: RawHttpRequestOptions): Promise<RawWireResponse> => {
        if (opts.url.endsWith(DEFAULT_E2EE_PROFILE.icdcPath)) {
          return { status: 200, body: JSON.stringify({ status: 'ok', icdc_seq: 1, device_identities: [] }) };
        }
        return { status: 200, body };
      });
      const ch = createE2EEChannel({
        httpTransport: { requestRaw },
        signalBackend: backend,
        webSocketFactory: createNoiseWebSocketServer(() => undefined, () => undefined).factory,
      });
      await expect(ch.connect({ userId: '10042', catToken: 'tok' })).rejects.toMatchObject({ category: 'parse' });
    }

    const storeChild = DeviceKeyStore.createInMemory(backend);
    storeChild.setAssignedIdentity('10042', 1);
    const initialSpkId = storeChild.signedPreKeyId;
    const childCountSrv = createNoiseWebSocketServer(
      (conn) => conn.sendNode({ tag: 'success', attrs: {} }),
      (node, conn) => {
        const id = node.attrs['id'] ?? '';
        if (node.tag === 'iq' && findChildNode(node, 'count')) {
          conn.sendNode({ tag: 'iq', attrs: { id, type: 'result' }, content: [{ tag: 'count', attrs: { value: '25' } }] });
        } else if (node.tag === 'iq' && node.attrs['xmlns'] === DEFAULT_E2EE_PROFILE.deviceListXmlns) {
          conn.sendNode({ tag: 'iq', attrs: { id, type: 'result' }, content: [{ tag: 'users', attrs: {}, content: [] }] });
        }
      },
    );
    const chChild = createE2EEChannel({
      signalBackend: backend,
      store: storeChild,
      webSocketFactory: childCountSrv.factory,
      keepaliveIntervalMs: 60_000,
    });
    await chChild.connect({ userId: '10042', catToken: 'tok' });
    expect(storeChild.signedPreKeyId).toBe(initialSpkId);
    await expect(chChild.sendText('20099', 'nobody')).rejects.toMatchObject({ category: 'upstream' });
    expect(childCountSrv.connections[0]?.receivedNodes.some((n) => n.tag === 'message')).toBe(false);
    await chChild.disconnect();

    const storeTimeout = DeviceKeyStore.createInMemory(backend);
    storeTimeout.setAssignedIdentity('10042', 2);
    const spkBeforeTimeout = storeTimeout.signedPreKeyId;
    const timeoutSrv = createNoiseWebSocketServer(
      (conn) => conn.sendNode({ tag: 'success', attrs: {} }),
      (node, conn) => {
        const id = node.attrs['id'] ?? '';
        if (node.tag === 'iq' && findChildNode(node, 'count')) {
          conn.sendNode({ tag: 'iq', attrs: { id, type: 'error' } });
        }
      },
    );
    const chTimeout = createE2EEChannel({
      signalBackend: backend,
      store: storeTimeout,
      webSocketFactory: timeoutSrv.factory,
      keepaliveIntervalMs: 60_000,
    });
    await chTimeout.connect({ userId: '10042', catToken: 'tok' });
    expect(storeTimeout.signedPreKeyId).toBe(spkBeforeTimeout);
    await chTimeout.disconnect();

    let underlyingClosed = false;
    let emitWsError: ((err: Error) => void) | null = null;
    const baseErrSrv = createNoiseWebSocketServer(
      (conn) => conn.sendNode({ tag: 'success', attrs: {} }),
      (node, conn) => {
        if (node.tag === 'iq' && findChildNode(node, 'count')) {
          conn.sendNode({ tag: 'iq', attrs: { id: node.attrs['id'] ?? '', type: 'result', value: '50' } });
        }
      },
    );
    const wrappedFactory: WebSocketFactory = (url, opts) => {
      const inner = baseErrSrv.factory(url, opts);
      if (inner instanceof Promise) throw new Error('Expected synchronous fake WebSocket');
      const origClose = inner.close.bind(inner);
      const origOn = inner.on.bind(inner);
      inner.close = (code?: number, reason?: string) => { underlyingClosed = true; origClose(code, reason); };
      inner.on = (ev: string, fn: (...a: unknown[]) => void) => {
        if (ev === 'error') emitWsError = (err: Error) => fn(err);
        return origOn(ev, fn);
      };
      return inner;
    };
    const chErr = createE2EEChannel({
      signalBackend: backend,
      store: storeTimeout,
      webSocketFactory: wrappedFactory,
      keepaliveIntervalMs: 15_000,
    });
    await chErr.connect({ userId: '10042', catToken: 'tok' });
    (emitWsError as ((err: Error) => void) | null)?.(new Error('corrupt frame'));
    expect(chErr.isConnected).toBe(false);
    expect(underlyingClosed).toBe(true);
  });
});
