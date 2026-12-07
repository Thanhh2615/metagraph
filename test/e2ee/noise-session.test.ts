import { describe, expect, it } from 'vitest';
import {
  DEFAULT_E2EE_PROFILE,
  KEEPALIVE_FRAME,
  MAX_NOISE_COUNTER,
  NoiseCipher,
  NoiseFrameReader,
  NoiseHandshake,
  buildNoiseNonce,
  computeX25519SharedSecret,
  deriveX25519PublicKey,
  encodeClientPayload,
  encodeNoiseFrame,
  generateX25519KeyPair,
  performNoiseClientHandshake,
  performNoiseServerHandshake,
  type NoiseStreamIo,
} from '../../src/e2ee/index.js';

function createDuplexPair(): { readonly client: NoiseStreamIo; readonly server: NoiseStreamIo } {
  const createChannel = () => {
    const queue: Buffer[] = [];
    let total = 0;
    let pending: { readonly len: number; readonly resolve: (data: Buffer) => void } | null = null;

    const drain = (len: number): Buffer => {
      const out = Buffer.alloc(len);
      let offset = 0;
      while (offset < len && queue.length > 0) {
        const head = queue[0];
        if (head === undefined) break;
        const needed = len - offset;
        if (head.length <= needed) {
          head.copy(out, offset);
          offset += head.length;
          queue.shift();
        } else {
          head.copy(out, offset, 0, needed);
          queue[0] = head.subarray(needed);
          offset += needed;
        }
      }
      total -= len;
      return out;
    };

    return {
      push(chunk: Buffer): void {
        queue.push(Buffer.from(chunk));
        total += chunk.length;
        if (pending !== null && total >= pending.len) {
          const current = pending;
          pending = null;
          current.resolve(drain(current.len));
        }
      },
      readExact(len: number): Promise<Buffer> {
        if (len === 0) return Promise.resolve(Buffer.alloc(0));
        if (total >= len) return Promise.resolve(drain(len));
        return new Promise((resolve) => {
          pending = { len, resolve };
        });
      },
    };
  };

  const c2s = createChannel();
  const s2c = createChannel();
  return {
    client: { send: (data) => c2s.push(data), readExact: (len) => s2c.readExact(len) },
    server: { send: (data) => s2c.push(data), readExact: (len) => c2s.readExact(len) },
  };
}

describe('X25519 helpers', () => {
  it('derives matching public keys and symmetric DH shared secrets', () => {
    const alice = generateX25519KeyPair();
    const bob = generateX25519KeyPair();
    expect(alice.privateKey.length).toBe(32);
    expect(alice.publicKey.length).toBe(32);
    expect(deriveX25519PublicKey(alice.privateKey).equals(alice.publicKey)).toBe(true);

    const secretA = computeX25519SharedSecret(alice.privateKey, bob.publicKey);
    const secretB = computeX25519SharedSecret(bob.privateKey, alice.publicKey);
    expect(secretA.length).toBe(32);
    expect(secretA.equals(secretB)).toBe(true);
  });

  it('rejects wrong key lengths and all-zero low-order public keys', () => {
    const alice = generateX25519KeyPair();
    expect(() => deriveX25519PublicKey(Buffer.alloc(16))).toThrow(/32 bytes/i);
    expect(() => computeX25519SharedSecret(alice.privateKey, Buffer.alloc(32))).toThrow(
      /low-order|zero/i,
    );
  });
});

describe('NoiseCipher', () => {
  it('builds 4-zero + 8B BE counter nonces, authenticates AAD/tag, and guards overflow', () => {
    const nonce = buildNoiseNonce(0x0102030405060708n);
    expect(nonce.equals(Buffer.from('000000000102030405060708', 'hex'))).toBe(true);

    const key = Buffer.alloc(32, 0x42);
    const enc = new NoiseCipher(key);
    const dec = new NoiseCipher(key);
    const aad = Buffer.from('transcript-hash');

    const ct1 = enc.encrypt(Buffer.from('first message'), aad);
    const ct2 = enc.encrypt(Buffer.alloc(0), aad);
    expect(enc.getCounter()).toBe(2n);
    expect(ct2.length).toBe(16);

    expect(dec.decrypt(ct1, aad).toString('utf8')).toBe('first message');
    expect(dec.decrypt(ct2, aad).length).toBe(0);

    const validThird = enc.encrypt(Buffer.from('secret'));
    const bad = Buffer.from(validThird);
    bad[0] = (bad[0] ?? 0) ^ 0xff;
    const counterBeforeBad = dec.getCounter();
    expect(() => dec.decrypt(bad)).toThrow();
    expect(dec.getCounter()).toBe(counterBeforeBad);
    expect(dec.decrypt(validThird).toString('utf8')).toBe('secret');
    expect(dec.getCounter()).toBe(counterBeforeBad + 1n);

    const exhausted = new NoiseCipher(key, MAX_NOISE_COUNTER);
    expect(() => exhausted.encrypt(Buffer.from('overflow'))).toThrow(/overflow|nonce/i);
  });
});

describe('NoiseFrameReader and encodeNoiseFrame', () => {
  it('reassembles byte-fragmented frames, multi-frame chunks, and handles keepalives', () => {
    const f1 = encodeNoiseFrame(Buffer.from('alpha'));
    const f2 = encodeNoiseFrame(Buffer.from('beta-payload'));
    expect(KEEPALIVE_FRAME.equals(Buffer.from([0, 0, 0]))).toBe(true);

    const combined = Buffer.concat([KEEPALIVE_FRAME, f1, KEEPALIVE_FRAME, f2]);
    const reader = new NoiseFrameReader();
    const collected: Buffer[] = [];
    for (let i = 0; i < combined.length; i += 1) {
      collected.push(...reader.push(combined.subarray(i, i + 1)));
    }
    expect(collected.map((entry) => entry.toString('utf8'))).toEqual(['alpha', 'beta-payload']);
    expect(reader.keepaliveCount).toBe(2);
    expect(reader.pendingBytes).toBe(0);

    const keepaliveReader = new NoiseFrameReader({ includeKeepalive: true });
    expect(keepaliveReader.push(Buffer.concat([KEEPALIVE_FRAME, f1])).map((b) => b.length)).toEqual([
      0,
      5,
    ]);
  });

  it('rejects oversized frames during encoding and decoding', () => {
    const smallReader = new NoiseFrameReader({ maxFrameLength: 8 });
    expect(() => smallReader.push(encodeNoiseFrame(Buffer.alloc(16, 1)))).toThrow(/max/i);
  });
});

describe('Noise_XX_25519_AESGCM_SHA256 handshake', () => {
  it('completes full initiator <-> responder handshake and bidirectional encrypted round-trip', async () => {
    const { client, server } = createDuplexPair();
    const clientStatic = generateX25519KeyPair();
    const serverStatic = generateX25519KeyPair();
    const serverCert = Buffer.from('signed-server-cert-fixture');
    const clientPayload = encodeClientPayload({
      username: 123456789n,
      deviceId: 5,
      catTokenBase64: 'dG9rZW4=',
    });

    const [clientSession, serverSession] = await Promise.all([
      performNoiseClientHandshake(client, {
        clientStaticPrivateKey: clientStatic.privateKey,
        clientPayload,
        pattern: DEFAULT_E2EE_PROFILE.noisePattern,
        prologue: DEFAULT_E2EE_PROFILE.noisePrologue,
      }),
      performNoiseServerHandshake(server, {
        serverStaticPrivateKey: serverStatic.privateKey,
        serverCertificate: serverCert,
        pattern: DEFAULT_E2EE_PROFILE.noisePattern,
        prologue: DEFAULT_E2EE_PROFILE.noisePrologue,
      }),
    ]);

    expect(clientSession.serverStaticKey.equals(serverStatic.publicKey)).toBe(true);
    expect(clientSession.serverCertificate.equals(serverCert)).toBe(true);
    expect(serverSession.clientStaticKey.equals(clientStatic.publicKey)).toBe(true);
    expect(serverSession.clientPayload.equals(clientPayload)).toBe(true);
    expect(clientSession.sendKey.equals(serverSession.recvKey)).toBe(true);
    expect(clientSession.recvKey.equals(serverSession.sendKey)).toBe(true);

    const clientReader = new NoiseFrameReader();
    const serverReader = new NoiseFrameReader();

    for (const text of ['hello server', 'second stanza', '']) {
      const wire = encodeNoiseFrame(clientSession.sendCipher.encrypt(Buffer.from(text, 'utf8')));
      const [frame] = serverReader.push(wire);
      expect(frame).toBeDefined();
      const plain = serverSession.recvCipher.decrypt(frame ?? Buffer.alloc(0));
      expect(plain.toString('utf8')).toBe(text);
    }

    for (const text of ['<success/>', '<ack id="1"/>']) {
      const wire = encodeNoiseFrame(serverSession.sendCipher.encrypt(Buffer.from(text, 'utf8')));
      const [frame] = clientReader.push(wire);
      expect(frame).toBeDefined();
      const plain = clientSession.recvCipher.decrypt(frame ?? Buffer.alloc(0));
      expect(plain.toString('utf8')).toBe(text);
    }
  });

  it('fails handshake authentication when Noise prologue diverges', async () => {
    const { client, server } = createDuplexPair();
    const clientStatic = generateX25519KeyPair();
    const serverStatic = generateX25519KeyPair();

    const handshake = Promise.all([
      performNoiseClientHandshake(client, {
        clientStaticPrivateKey: clientStatic.privateKey,
        clientPayload: Buffer.from('payload'),
        prologue: 'EX\x06\x03',
      }),
      performNoiseServerHandshake(server, {
        serverStaticPrivateKey: serverStatic.privateKey,
        serverCertificate: Buffer.from('cert'),
        prologue: 'EX\x06\x04',
      }),
    ]);

    await expect(handshake).rejects.toThrow();
    const state = new NoiseHandshake();
    expect(() => state.encryptAndHash(Buffer.from('no-key'))).toThrow(/key/i);
  });
});
