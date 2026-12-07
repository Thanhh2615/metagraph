import { randomBytes, randomUUID } from 'node:crypto';
import { MetaGraphError } from '../core/protocol/errors.js';
import { type Logger, NOOP_LOGGER } from '../core/transport/contracts.js';
import { HttpTransport } from '../core/transport/http-transport.js';
import { isRecord, readNumber } from '../core/utils/guard.js';
import { findChildNode, findDescendantNode, parseDeviceListNode, parsePreKeyBundleNode, unmarshalNode } from './binary-decoder.js';
import { buildUnifiedSessionId, encodeIq, encodeNode, encodePreKeyUpload, encodePresenceAvailable, encodePrimingNode, encodeSetPassive, marshalNode, type BinaryEncoderOptions } from './binary-encoder.js';
import { RetryJournal, buildIcdcRegistrationForm, buildMessageFanout, classifyDeviceFailure, computeParticipantHash, evaluateReceiptNode, parseValidDeviceId } from './delivery-journal.js';
import { formatProtocolAddress, jidToProtocolAddress, normalizeThreadToJid, samePeerDevice, samePeerUser, toBarePeerJid, uniqueJids } from './jid.js';
import { encryptE2EEMedia, inferE2EEMediaType, isMediaUploadConfigExpired, parseMediaConnNode, uploadEncryptedMedia } from './media-crypto.js';
import { mergeE2EEProfile, type E2EEWireProfile } from './profile.js';
import { encodeClientPayload, encodeMediaMessage, encodeMessageApplication, encodeMessageTransport, encodeTextMessage } from './protobuf-writer.js';
import { DeviceKeyStore, generatePreKeys, generateSignedPreKey, loadDefaultSignalBackend, validatePeerBundle, withPeerLock, type SignalBackend } from './signal-store.js';
import { E2EESocket, type WebSocketFactory } from './socket.js';
import { DEFAULT_TOKEN_DICTIONARY, buildReverseTokenLookup } from './token-dict.js';
import type { BinaryNode, ChatState, DeviceFailure, E2EEChannelBaseOptions, E2EEConnectOptions, E2EESendMediaOptions, E2EESendResult, MediaFields, MediaUploadConfig, RawPreKeyBundle, RetryEntry, TokenDictionary } from './types.js';

export type { E2EEConnectOptions, E2EESendMediaOptions };
/** Construction options for `E2EEChannel`. */
export interface E2EEChannelOptions extends E2EEChannelBaseOptions {
  readonly webSocketFactory?: WebSocketFactory;
  readonly signalBackend?: SignalBackend;
  readonly store?: DeviceKeyStore;
}
interface PendingIq { readonly resolve: (node: BinaryNode) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout>; }
const HANDSHAKE_TIMEOUT_MS = 15_000, IQ_TIMEOUT_MS = 20_000, ACK_TIMEOUT_MS = 15_000, PREKEY_REFILL_THRESHOLD = 10, PREKEY_UPLOAD_COUNT = 50;

/** High-level E2EE messaging channel coordinating registration, Noise transport, Signal fanout, media, and retries. */
export class E2EEChannel {
  private readonly profile: E2EEWireProfile;
  private readonly dict: TokenDictionary;
  private readonly encOpts: BinaryEncoderOptions;
  private readonly http: Pick<HttpTransport, 'requestRaw'>;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly retryJournal: RetryJournal;
  private readonly pendingIqs = new Map<string, PendingIq>();
  private readonly pendingWaiters = new Set<() => void>();
  private backend?: SignalBackend;
  private store?: DeviceKeyStore;
  private socket: E2EESocket | null = null;
  private pendingConnect: Promise<string> | null = null;
  private mediaConfig: MediaUploadConfig | null = null;
  private connected = false;
  private activeSelfJid = '';
  constructor(private readonly options: E2EEChannelOptions = {}) {
    this.profile = mergeE2EEProfile(options.profile);
    this.dict = options.tokenDict ?? DEFAULT_TOKEN_DICTIONARY;
    this.encOpts = { dict: this.dict, lookup: buildReverseTokenLookup(this.dict), serverDomain: this.profile.serverDomain, serviceDomain: this.profile.serviceDomain };
    this.http = options.httpTransport ?? new HttpTransport();
    this.logger = options.logger ?? NOOP_LOGGER;
    this.now = options.now ?? Date.now;
    this.retryJournal = new RetryJournal({ now: this.now });
    if (options.signalBackend !== undefined) this.backend = options.signalBackend;
    if (options.store !== undefined) this.store = options.store;
  }
  get isConnected(): boolean { return this.connected && (this.socket?.isConnected ?? false); }
  get selfJid(): string { return this.activeSelfJid; }

  async connect(options: E2EEConnectOptions): Promise<string> {
    if (this.pendingConnect !== null) return this.pendingConnect;
    const run = this.connectWithRecovery(options);
    this.pendingConnect = run;
    try { return await run; } finally { this.pendingConnect = null; }
  }
  async sendText(recipientId: string, text: string, options?: { readonly replyToMessageId?: string }): Promise<E2EESendResult> {
    this.requireConnected();
    const toJid = normalizeThreadToJid(recipientId, this.profile.serverDomain);
    const replyTo = options?.replyToMessageId !== undefined ? { messageId: options.replyToMessageId, chatJid: toJid, senderJid: toJid } : undefined;
    const { messageApp, frankingTag } = encodeMessageApplication(encodeTextMessage(text), replyTo);
    return this.submitApplication(toJid, messageApp, frankingTag);
  }
  async sendMedia(recipientId: string, data: Buffer, fileName: string, options?: E2EESendMediaOptions): Promise<E2EESendResult> {
    this.requireConnected();
    const inferred = inferE2EEMediaType(fileName);
    const toJid = normalizeThreadToJid(recipientId, this.profile.serverDomain);
    const enc = encryptE2EEMedia(data, inferred.type, { hkdfInfo: this.profile.mediaHkdfInfo });
    const cfg = await this.getMediaUploadConfig();
    const uploaded = await uploadEncryptedMedia(this.http, {
      host: cfg.host, auth: cfg.auth, data: enc.dataToUpload, fileEncSHA256: enc.fileEncSHA256,
      type: inferred.type, profile: this.profile, refreshConfig: () => this.getMediaUploadConfig(true),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });
    const fields: MediaFields = {
      mimeType: options?.mimeType ?? inferred.mimeType, fileSHA256: enc.fileSHA256, fileLength: enc.fileLength,
      mediaKey: enc.mediaKey, fileEncSHA256: enc.fileEncSHA256, directPath: uploaded.directPath, objectId: uploaded.objectId,
      ...(options?.caption !== undefined ? { caption: options.caption } : {}), ...(options?.ptt !== undefined ? { ptt: options.ptt } : {}),
      ...(inferred.type === 'document' ? { fileName } : {}),
    };
    const replyTo = options?.replyToMessageId !== undefined ? { messageId: options.replyToMessageId, chatJid: toJid, senderJid: toJid } : undefined;
    const { messageApp, frankingTag } = encodeMessageApplication(encodeMediaMessage(inferred.type, fields), replyTo);
    return { ...(await this.submitApplication(toJid, messageApp, frankingTag)), directPath: uploaded.directPath };
  }
  async sendChatState(recipientId: string, state: ChatState = 'composing'): Promise<void> {
    if (!this.isConnected || this.socket === null) return;
    const toJid = normalizeThreadToJid(recipientId, this.profile.serverDomain);
    await this.socket.sendFrame(marshalNode(encodeNode('chatstate', { to: toJid }, [encodeNode(state, {}, undefined, this.encOpts)], this.encOpts), this.encOpts));
  }
  async getMediaUploadConfig(forceRefresh = false): Promise<MediaUploadConfig> {
    if (!forceRefresh && this.mediaConfig !== null && !isMediaUploadConfigExpired(this.mediaConfig, this.now())) return this.mediaConfig;
    const res = await this.queryIq('set', 'w:m', [encodeNode('media_conn', {}, undefined, this.encOpts)]);
    this.mediaConfig = parseMediaConnNode(findDescendantNode(res, 'media_conn'), this.profile.defaultMediaHost, this.now());
    return this.mediaConfig;
  }
  async handleReceipt(node: BinaryNode): Promise<void> {
    const id = node.attrs['id'] ?? '';
    const entry = this.retryJournal.get(id);
    if (entry === undefined || this.store === undefined || this.backend === undefined || this.socket === null) return;
    const task = evaluateReceiptNode(node, entry, this.activeSelfJid, this.profile.serverDomain);
    if (task !== undefined) await this.resendForDevice(id, task.jid, task.identity, task.count, node, entry);
  }
  async disconnect(): Promise<void> {
    this.clearPending(); this.retryJournal.clear();
    if (this.socket !== null) { this.socket.close(); this.socket = null; }
    this.connected = false; this.mediaConfig = null;
  }

  private async connectWithRecovery(options: E2EEConnectOptions): Promise<string> {
    try { return await this.connectOnce(options, false); } catch (error: unknown) {
      const canRetry = error instanceof MetaGraphError && error.code === 415 && this.store?.jidDevice !== undefined;
      await this.disconnect();
      if (!canRetry) throw error;
      try { return await this.connectOnce(options, true); } catch (retryError: unknown) { await this.disconnect(); throw retryError; }
    }
  }

  private async connectOnce(options: E2EEConnectOptions, refreshRegistration: boolean): Promise<string> {
    if (this.isConnected) return this.activeSelfJid;
    if (!/^\d+$/.test(options.userId)) throw new MetaGraphError({ category: 'validation', message: 'E2EE userId must be numeric' });
    this.backend ??= await loadDefaultSignalBackend();
    this.store ??= options.deviceStorePath !== undefined ? DeviceKeyStore.fromFile(options.deviceStorePath, this.backend) : DeviceKeyStore.createInMemory(this.backend);
    const catToken = options.catToken ?? (options.resolveCatToken !== undefined ? await options.resolveCatToken() : '');
    if (catToken.length === 0) throw new MetaGraphError({ category: 'validation', message: 'Missing E2EE CAT authentication token' });
    if (options.deviceId !== undefined && this.store.jidDevice === undefined && !refreshRegistration) {
      this.store.setAssignedIdentity(options.userId, parseValidDeviceId(options.deviceId, 'deviceId', 'validation'));
    }
    if (this.store.jidDevice === undefined || refreshRegistration) {
      this.store.setAssignedIdentity(options.userId, await this.registerDevice(options.userId, catToken, this.store, options));
    }
    const deviceId = this.store.jidDevice ?? 0;
    const socket = this.createSocket();
    this.socket = socket;
    const payload = encodeClientPayload({ username: BigInt(options.userId), deviceId, catTokenBase64: catToken, userAgent: options.userAgent ?? this.profile.userAgent });
    const noisePrivateKey = this.store.noiseKeyPriv;
    const result = await this.awaitFrame(socket, this.options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS, (n) => n.tag === 'success' || n.tag === 'failure', () => socket.connect({
      noisePrivateKey, clientPayload: payload,
      ...(options.cookie !== undefined ? { cookie: options.cookie } : {}),
      ...(options.userAgent !== undefined ? { userAgent: options.userAgent } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    }));
    if (result === undefined) throw new MetaGraphError({ category: 'network', message: 'E2EE handshake timed out or disconnected' });
    if (result.tag === 'failure') {
      const reason = Number(result.attrs['reason']);
      throw new MetaGraphError({ category: 'auth', message: `E2EE handshake failure: ${result.attrs['reason'] ?? 'unknown'}`, ...(Number.isInteger(reason) ? { code: reason } : {}) });
    }
    this.connected = true;
    this.activeSelfJid = `${options.userId}.${deviceId}@${this.profile.serverDomain}`;
    await socket.sendFrame(encodePresenceAvailable('false', this.encOpts));
    await socket.sendFrame(encodePrimingNode(buildUnifiedSessionId(this.now()), this.encOpts));
    await socket.sendFrame(encodeSetPassive('active-stream', false, this.encOpts));
    await this.syncPreKeys();
    return this.activeSelfJid;
  }
  private createSocket(): E2EESocket {
    const socket = new E2EESocket({
      url: this.profile.socketUrl, origin: this.profile.origin, noisePattern: this.profile.noisePattern, noisePrologue: this.profile.noisePrologue, logger: this.logger,
      ...(this.options.keepaliveIntervalMs !== undefined ? { keepaliveIntervalMs: this.options.keepaliveIntervalMs } : {}),
      ...(this.options.webSocketFactory !== undefined ? { webSocketFactory: this.options.webSocketFactory } : {}),
      ...(this.options.verifyServerCertificate !== undefined ? { verifyServerCertificate: this.options.verifyServerCertificate } : {}),
    });
    const onDown = (): void => { if (this.socket === socket) { this.connected = false; this.socket = null; this.clearPending(); socket.close(); } };
    socket.on('disconnected', onDown); socket.on('error', onDown);
    socket.on('frame', (frame: Buffer) => this.handleInboundFrame(socket, frame));
    return socket;
  }
  private handleInboundFrame(socket: E2EESocket, frame: Buffer): void {
    let node: BinaryNode;
    try { node = unmarshalNode(frame, { dict: this.dict, adJidDomain: this.profile.serviceDomain }); } catch { return; }
    if (node.tag === 'receipt') void this.handleReceipt(node).catch(() => this.logger.warn('[metagraph:e2ee] Receipt retry failed'));
    if (node.tag !== 'iq') return;
    const id = node.attrs['id'] ?? '';
    if (node.attrs['xmlns'] === 'urn:xmpp:ping' && node.attrs['type'] === 'get') {
      void socket.sendFrame(encodeIq({ id, to: node.attrs['from'] ?? this.profile.serviceDomain, type: 'result' }, undefined, this.encOpts)).catch(() => undefined);
      return;
    }
    const pending = this.pendingIqs.get(id);
    if (pending === undefined) return;
    clearTimeout(pending.timer); this.pendingIqs.delete(id);
    if (node.attrs['type'] === 'result') pending.resolve(node);
    else pending.reject(new MetaGraphError({ category: 'upstream', message: `IQ error: ${node.attrs['type'] ?? 'unknown'}` }));
  }
  private async postRegForm(path: string, headers: Readonly<Record<string, string>>, body: string, label: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const res = await this.http.requestRaw({ method: 'POST', url: `${this.profile.registerOrigin}${path}`, headers, body, responseType: 'text', ...(signal !== undefined ? { signal } : {}) });
    if (res.status < 200 || res.status >= 300) throw new MetaGraphError({ category: 'upstream', httpStatus: res.status, message: `${label} failed (HTTP ${res.status})` });
    let parsed: unknown = res.body;
    if (typeof res.body === 'string') {
      try { parsed = JSON.parse(res.body); } catch (cause: unknown) { throw new MetaGraphError({ category: 'parse', message: `Failed to parse ${label} JSON response`, cause }); }
    }
    if (!isRecord(parsed)) throw new MetaGraphError({ category: 'parse', message: `Invalid ${label} response body` });
    return parsed;
  }
  private async registerDevice(userId: string, catToken: string, store: DeviceKeyStore, opts: E2EEConnectOptions): Promise<number> {
    const reg = this.profile.registration;
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'User-Agent': opts.userAgent ?? this.profile.userAgent,
      Origin: this.profile.origin, Referer: this.profile.registerReferer,
      ...(opts.cookie !== undefined && opts.cookie.length > 0 ? { Cookie: opts.cookie } : {}),
    };
    const fetchBody = new URLSearchParams({ [reg.userIdField]: userId, [reg.deviceIdField]: store.deviceUuid, [reg.appIdField]: reg.appId, [reg.catTokenField]: catToken }).toString();
    const fetchJson = await this.postRegForm(this.profile.icdcPath, headers, fetchBody, 'ICDC fetch', opts.signal);
    const rawIds = Array.isArray(fetchJson['device_identities']) ? fetchJson['device_identities'] : [];
    const existingIdentities: Buffer[] = rawIds.filter((item): item is string => typeof item === 'string').map((item) => Buffer.from(item, 'base64'));
    const regBody = buildIcdcRegistrationForm({
      reg, userId, catToken, deviceUuid: store.deviceUuid, registrationId: store.registrationId,
      signedPreKeyId: store.signedPreKeyId, signedPreKeyPub: store.getSignedPreKeyPublicKey(), signedPreKeySig: store.signedPreKeySig,
      ownIdentityPub: store.getIdentityPublicKey(), existingIdentities, currentSeq: readNumber(fetchJson, 'icdc_seq') ?? 0,
      timestampSec: Math.floor(this.now() / 1000), signIdentity: (u) => store.signIdentity(u),
    });
    const regJson = await this.postRegForm(this.profile.registerPath, headers, regBody, 'Device registration', opts.signal);
    return parseValidDeviceId(regJson[reg.responseDeviceIdField], 'assigned device ID', 'parse');
  }
  private async syncPreKeys(): Promise<void> {
    if (this.store === undefined || this.backend === undefined || this.socket === null) return;
    const res = await this.queryIq('get', 'encrypt', [encodeNode('count', {}, undefined, this.encOpts)], 5_000).catch(() => null);
    if (res === null) return;
    const rawCount = findChildNode(res, 'count')?.attrs['value'] ?? res.attrs['value'];
    if (rawCount === undefined || !/^\d+$/.test(rawCount.trim()) || Number(rawCount.trim()) >= PREKEY_REFILL_THRESHOLD) return;
    const preKeys = generatePreKeys(this.store, this.backend, PREKEY_UPLOAD_COUNT);
    const spk = generateSignedPreKey(this.store, this.backend);
    await this.socket.sendFrame(encodePreKeyUpload(this.store.registrationId, this.store.getIdentityPublicKey(), { id: spk.id, pubKey: spk.publicKey, signature: spk.signature }, preKeys.map((pk) => ({ id: pk.id, pubKey: pk.publicKey })), this.encOpts));
  }

  private async submitApplication(toJid: string, messageApp: Buffer, frankingTag: Buffer): Promise<E2EESendResult> {
    const socket = this.requireConnected();
    const domain = this.profile.serverDomain;
    const bareUsers = uniqueJids([toBarePeerJid(toJid, domain), toBarePeerJid(this.activeSelfJid, domain)], domain);
    const discRes = await this.queryIq('get', this.profile.deviceListXmlns, [encodeNode('users', {}, bareUsers.map((jid) => encodeNode('user', { jid }, undefined, this.encOpts)), this.encOpts)]);
    const snapshot = parseDeviceListNode(discRes, bareUsers, domain);
    const targets = snapshot.devices.filter((jid) => !samePeerDevice(jid, this.activeSelfJid, domain));
    const phash = computeParticipantHash(targets, domain);
    const successful = new Map<string, { readonly node: Buffer; readonly identity: string }>();
    const recipientFailed: DeviceFailure[] = [];
    const syncFailed: DeviceFailure[] = [];
    for (const jid of targets) {
      const isOwn = samePeerUser(jid, this.activeSelfJid, domain);
      try { successful.set(jid, await this.encryptForDevice(jid, messageApp, isOwn ? { destinationJid: toJid, phash } : undefined)); }
      catch (err: unknown) { (isOwn ? syncFailed : recipientFailed).push(classifyDeviceFailure(jid, err)); }
    }
    if (successful.size === 0) {
      throw new MetaGraphError({ category: 'upstream', message: targets.length === 0 ? 'No target E2EE devices discovered' : 'Failed to encrypt E2EE message for any target device' });
    }
    const messageId = BigInt(`0x${randomBytes(8).toString('hex')}`).toString();
    const timestampMs = this.now();
    const frame = marshalNode(encodeNode('message', { to: toJid, type: 'text', id: messageId }, [
      encodeNode('participants', {}, Array.from(successful.values(), (v) => v.node), this.encOpts),
      encodeNode('franking', {}, [encodeNode('franking_tag', {}, frankingTag, this.encOpts)], this.encOpts),
      encodeNode('trace', {}, [encodeNode('request_id', {}, Buffer.from(randomUUID().replace(/-/g, ''), 'hex'), this.encOpts)], this.encOpts),
    ], this.encOpts), this.encOpts);
    this.retryJournal.add(messageId, { toJid, messageApp, frankingTag, createdAt: timestampMs, timestamp: Math.floor(timestampMs / 1000), identities: new Map(Array.from(successful, ([j, v]) => [j, v.identity])), attempts: new Map(), delivered: new Set() });
    const ack = await this.awaitFrame(socket, this.options.ackTimeoutMs ?? ACK_TIMEOUT_MS, (n) => n.tag === 'ack' && n.attrs['id'] === messageId && n.attrs['class'] === 'message', () => socket.sendFrame(frame), true);
    if (ack?.attrs['error'] !== undefined || ack?.attrs['type'] === 'error') { this.retryJournal.delete(messageId); throw new MetaGraphError({ category: 'upstream', message: 'Server rejected E2EE message submission' }); }
    const mismatch = ack?.attrs['phash'] !== undefined && ack.attrs['phash'] !== phash;
    const fanout = buildMessageFanout(targets, Array.from(successful.keys()), recipientFailed, syncFailed, this.activeSelfJid, domain);
    const complete = bareUsers.every((u) => snapshot.confirmedUsers.includes(u));
    return { messageId, timestampMs, fanout, coverage: mismatch || !complete ? 'unknown' : recipientFailed.length > 0 || syncFailed.length > 0 ? 'partial' : 'complete', submission: ack !== undefined ? 'accepted' : 'unconfirmed' };
  }
  private async encryptForDevice(jid: string, messageApp: Buffer, dsm?: { readonly destinationJid: string; readonly phash: string }): Promise<{ readonly node: Buffer; readonly identity: string }> {
    const { store, backend } = this;
    if (store === undefined || backend === undefined) throw new MetaGraphError({ category: 'validation', message: 'E2EE store unavailable' });
    const address = jidToProtocolAddress(jid, this.profile.serverDomain);
    const key = formatProtocolAddress(address);
    return withPeerLock(store, key, async () => {
      if (!((await store.loadSession(key))?.haveOpenSession() ?? false)) {
        const bundle = await this.getPreKeyBundle(jid);
        validatePeerBundle(backend, bundle);
        await backend.initOutgoingSession(store, address, bundle);
        store.setPeerIdentity(key, Buffer.from(bundle.identityKey).toString('base64'));
      }
      const enc = await backend.encryptMessage(store, address, encodeMessageTransport({ messageApp, ...(dsm !== undefined ? { dsm } : {}) }));
      return { node: encodeNode('to', { jid }, [encodeNode('enc', { v: '2', type: enc.type }, enc.ciphertext, this.encOpts)], this.encOpts), identity: store.getPeerIdentity(key) ?? '' };
    });
  }
  private async resendForDevice(id: string, jid: string, identity: string, count: number, receipt: BinaryNode, entry: RetryEntry): Promise<void> {
    const { store, backend, socket } = this;
    if (store === undefined || backend === undefined || socket === null) return;
    const address = jidToProtocolAddress(jid, this.profile.serverDomain);
    const key = formatProtocolAddress(address);
    await withPeerLock(store, key, async () => {
      if (entry.delivered.has(jid) || this.retryJournal.get(id) !== entry) return;
      const bundle = await this.getPreKeyBundle(jid);
      validatePeerBundle(backend, bundle);
      if (Buffer.from(bundle.identityKey).toString('base64') !== identity || store.getPeerIdentity(key) !== identity) throw new MetaGraphError({ category: 'auth', message: 'Retry receipt identity key mismatch' });
      const reg = findChildNode(receipt, 'registration')?.content;
      if (!Buffer.isBuffer(reg) || reg.length !== 4 || reg.readUInt32BE(0) !== bundle.registrationId) throw new MetaGraphError({ category: 'auth', message: 'Retry receipt registration ID mismatch' });
      await store.deleteSession(key); await backend.initOutgoingSession(store, address, bundle);
      const isOwn = samePeerUser(jid, this.activeSelfJid, this.profile.serverDomain);
      const enc = await backend.encryptMessage(store, address, encodeMessageTransport({ messageApp: entry.messageApp, ...(isOwn ? { dsm: { destinationJid: entry.toJid, phash: '' } } : {}) }));
      if (entry.delivered.has(jid) || this.retryJournal.get(id) !== entry || this.socket !== socket || !this.isConnected) return;
      await socket.sendFrame(marshalNode(encodeNode('message', { to: jid, id, type: 'text', t: String(entry.timestamp) }, [encodeNode('enc', { v: '2', type: enc.type, count: String(count) }, enc.ciphertext, this.encOpts)], this.encOpts), this.encOpts));
    });
  }

  private async getPreKeyBundle(jid: string): Promise<RawPreKeyBundle> {
    const res = await this.queryIq('get', 'encrypt', [encodeNode('key', {}, [encodeNode('user', { jid }, undefined, this.encOpts)], this.encOpts)]);
    return parsePreKeyBundleNode(res, jid, this.profile.serverDomain);
  }
  private queryIq(type: 'get' | 'set', xmlns: string, children: readonly Buffer[], timeoutMs = this.options.iqTimeoutMs ?? IQ_TIMEOUT_MS): Promise<BinaryNode> {
    const socket = this.requireConnected();
    const id = randomUUID();
    const frame = encodeIq({ id, to: this.profile.serviceDomain, type, xmlns }, children, this.encOpts);
    return new Promise<BinaryNode>((resolve, reject) => {
      const timer = setTimeout(() => { this.pendingIqs.delete(id); reject(new MetaGraphError({ category: 'network', message: `IQ timeout: ${id}` })); }, timeoutMs);
      timer.unref?.();
      this.pendingIqs.set(id, { resolve, reject, timer });
      socket.sendFrame(frame).catch((err: unknown) => { clearTimeout(timer); this.pendingIqs.delete(id); reject(err instanceof Error ? err : new Error(String(err))); });
    });
  }
  private awaitFrame(socket: E2EESocket, timeoutMs: number, match: (node: BinaryNode) => boolean, trigger: () => Promise<void>, swallowTriggerError = false): Promise<BinaryNode | undefined> {
    return new Promise<BinaryNode | undefined>((resolve, reject) => {
      let settled = false;
      const done = (node?: BinaryNode, err?: Error): void => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        socket.off('frame', onFrame); socket.off('disconnected', onStop); socket.off('error', onStop);
        this.pendingWaiters.delete(onStop);
        if (err !== undefined) reject(err); else resolve(node);
      };
      const onStop = (): void => done();
      const onFrame = (raw: Buffer): void => {
        try { const node = unmarshalNode(raw, { dict: this.dict, adJidDomain: this.profile.serviceDomain }); if (match(node)) done(node); } catch { /* ignore */ }
      };
      const timer = setTimeout(onStop, timeoutMs); timer.unref?.();
      socket.on('frame', onFrame); socket.on('disconnected', onStop); socket.on('error', onStop);
      this.pendingWaiters.add(onStop);
      trigger().catch((err: unknown) => swallowTriggerError ? done() : done(undefined, err instanceof Error ? err : new Error(String(err))));
    });
  }
  private requireConnected(): E2EESocket {
    if (!this.isConnected || this.socket === null) throw new MetaGraphError({ category: 'network', message: 'E2EE channel is not connected' });
    return this.socket;
  }
  private clearPending(): void {
    for (const [id, pending] of this.pendingIqs) { clearTimeout(pending.timer); this.pendingIqs.delete(id); pending.reject(new MetaGraphError({ category: 'network', message: 'E2EE disconnected' })); }
    for (const cancel of Array.from(this.pendingWaiters)) cancel();
    this.pendingWaiters.clear();
  }
}
/** Factory creating a configured `E2EEChannel` instance. */
export function createE2EEChannel(options?: E2EEChannelOptions): E2EEChannel { return new E2EEChannel(options); }
