import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { MetaGraphError } from '../core/protocol/errors.js';
import { isForbiddenKey, isRecord, readNumber, readString } from '../core/utils/guard.js';
import type { DeviceStateSnapshot, KeyPairBytes, PersistedKeyPair, ProtocolAddressParts, RawPreKeyBundle, SignalSessionRecord } from './types.js';
export type { DeviceStateSnapshot, SignalSessionRecord };
const MAX_KEY_ID = 16_777_215;
const MAX_PREKEY_BATCH = 500;
const SCHEMA_VERSION = 2;

/** Injectable Signal crypto/session backend allowing offline tests and lazy peer loading. */
export interface SignalBackend {
  generateKeyPair(): KeyPairBytes;
  getPublicFromPrivateKey(privateKey: Buffer): Buffer;
  calculateSignature(privateKey: Buffer, message: Buffer): Buffer;
  verifySignature(publicKey: Buffer, message: Buffer, signature: Buffer): boolean;
  deserializeSession(serialized: unknown): SignalSessionRecord;
  initOutgoingSession(store: DeviceKeyStore, address: ProtocolAddressParts, bundle: RawPreKeyBundle): Promise<void>;
  encryptMessage(
    store: DeviceKeyStore,
    address: ProtocolAddressParts,
    plaintext: Buffer,
  ): Promise<{ readonly type: 'msg' | 'pkmsg'; readonly ciphertext: Buffer }>;
}

function fail(message: string, cause?: unknown): never {
  throw new MetaGraphError({ category: 'validation', message, ...(cause !== undefined ? { cause } : {}) });
}

function readB64Key(record: Record<string, unknown>, key: string, bytes: number): Buffer {
  const encoded = readString(record, key);
  if (encoded === undefined) fail(`Invalid persisted device state: missing ${key}`);
  const decoded = Buffer.from(encoded, 'base64');
  if (decoded.length !== bytes) fail(`Invalid persisted key length for ${key}`);
  return decoded;
}

function readInt(record: Record<string, unknown>, key: string, min: number, max: number): number {
  const value = readNumber(record, key);
  if (value === undefined || !Number.isInteger(value) || value < min || value > max) {
    fail(`Invalid persisted integer for ${key}`);
  }
  return value;
}

function readPairMap(raw: unknown, label: string): Map<number, KeyPairBytes> {
  if (!isRecord(raw)) fail(`Invalid persisted ${label} map`);
  const out = new Map<number, KeyPairBytes>();
  for (const [rawId, entry] of Object.entries(raw)) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id < 1 || id > MAX_KEY_ID || !isRecord(entry)) {
      fail(`Invalid persisted ${label} entry: ${rawId}`);
    }
    out.set(id, { pubKey: readB64Key(entry, 'public_key', 33), privKey: readB64Key(entry, 'private_key', 32) });
  }
  return out;
}

function stripKeyPrefix(key: Buffer): Buffer {
  return key.length === 33 && key[0] === 0x05 ? Buffer.from(key.subarray(1)) : Buffer.from(key);
}

/** In-memory and atomic `0o600` JSON-persisted store for E2EE identity, prekeys, and Signal sessions. */
export class DeviceKeyStore {
  private readonly sessions = new Map<string, unknown>();
  private readonly peerIdentities = new Map<string, string>();
  private readonly preKeys = new Map<number, KeyPairBytes>();
  private readonly signedPreKeys = new Map<number, KeyPairBytes>();
  private identityKeyPriv: Buffer = Buffer.alloc(32);
  noiseKeyPriv: Buffer = Buffer.alloc(32);
  signedPreKeyPriv: Buffer = Buffer.alloc(32);
  signedPreKeyId = 1;
  signedPreKeySig: Buffer = Buffer.alloc(64);
  registrationId = 1;
  advSecretKey: Buffer = Buffer.alloc(32);
  deviceUuid = '';
  jidUser?: string;
  jidDevice?: number;
  nextPreKeyId = 1;

  private constructor(
    private readonly backend: SignalBackend,
    private readonly filePath?: string,
  ) {}

  static createInMemory(backend: SignalBackend): DeviceKeyStore {
    const store = new DeviceKeyStore(backend);
    store.initNew();
    return store;
  }

  static fromFile(filePath: string, backend: SignalBackend): DeviceKeyStore {
    if (filePath.trim().length === 0) fail('Device key store path is required');
    const store = new DeviceKeyStore(backend, filePath);
    if (existsSync(filePath)) {
      let parsed: unknown;
      try { parsed = JSON.parse(readFileSync(filePath, 'utf8')); } catch (error: unknown) {
        throw new MetaGraphError({ category: 'parse', message: 'Failed to parse persisted device state JSON', cause: error });
      }
      store.loadSnapshot(parsed);
      return store;
    }
    store.initNew();
    store.saveToFile();
    return store;
  }

  private initNew(): void {
    const identity = this.backend.generateKeyPair();
    const signed = this.backend.generateKeyPair();
    this.noiseKeyPriv = randomBytes(32);
    this.identityKeyPriv = Buffer.from(identity.privKey);
    this.signedPreKeyPriv = Buffer.from(signed.privKey);
    this.signedPreKeySig = this.backend.calculateSignature(identity.privKey, signed.pubKey);
    this.registrationId = (randomBytes(2).readUInt16BE(0) & 0x3fff) || 1;
    this.advSecretKey = randomBytes(32);
    this.deviceUuid = randomUUID();
    this.signedPreKeys.set(this.signedPreKeyId, signed);
  }

  private loadSnapshot(parsed: unknown): void {
    if (!isRecord(parsed) || parsed['schema_version'] !== SCHEMA_VERSION) {
      fail('Unsupported or invalid persisted device state schema_version');
    }
    this.noiseKeyPriv = readB64Key(parsed, 'noise_key_priv', 32);
    this.identityKeyPriv = readB64Key(parsed, 'identity_key_priv', 32);
    this.signedPreKeyPriv = readB64Key(parsed, 'signed_pre_key_priv', 32);
    this.signedPreKeyId = readInt(parsed, 'signed_pre_key_id', 1, MAX_KEY_ID);
    this.signedPreKeySig = readB64Key(parsed, 'signed_pre_key_sig', 64);
    this.registrationId = readInt(parsed, 'registration_id', 1, 0x7fffffff);
    this.advSecretKey = readB64Key(parsed, 'adv_secret_key', 32);
    const uuid = readString(parsed, 'device_uuid');
    if (uuid === undefined || uuid.length === 0) fail('Invalid persisted device_uuid');
    this.deviceUuid = uuid;
    this.nextPreKeyId = readInt(parsed, 'next_pre_key_id', 1, MAX_KEY_ID + 1);
    const jidUser = readString(parsed, 'jid_user');
    if (jidUser !== undefined) this.jidUser = jidUser;
    if (parsed['jid_device'] !== undefined) this.jidDevice = readInt(parsed, 'jid_device', 0, 65_535);
    const spkPub = this.backend.getPublicFromPrivateKey(this.signedPreKeyPriv);
    if (!this.backend.verifySignature(this.getOurIdentity().pubKey, spkPub, this.signedPreKeySig)) {
      fail('Invalid persisted Signal signed prekey signature');
    }
    for (const [id, pair] of readPairMap(parsed['pre_keys'], 'pre_keys')) this.preKeys.set(id, pair);
    for (const [id, pair] of readPairMap(parsed['signed_pre_keys'], 'signed_pre_keys')) this.signedPreKeys.set(id, pair);
    this.signedPreKeys.set(this.signedPreKeyId, { privKey: this.signedPreKeyPriv, pubKey: spkPub });
    this.loadStringRecord(parsed['sessions'], (k, v) => this.sessions.set(k, v));
    this.loadStringRecord(parsed['peer_identities'], (k, v) => {
      if (typeof v === 'string') this.peerIdentities.set(k, v);
    });
  }

  private loadStringRecord(raw: unknown, assign: (key: string, value: unknown) => void): void {
    if (!isRecord(raw)) return;
    for (const [key, value] of Object.entries(raw)) {
      if (!isForbiddenKey(key)) assign(key, value);
    }
  }

  private encodePairs(map: Map<number, KeyPairBytes>): Record<string, PersistedKeyPair> {
    const out: Record<string, PersistedKeyPair> = {};
    for (const [id, pair] of map) {
      out[String(id)] = { public_key: pair.pubKey.toString('base64'), private_key: pair.privKey.toString('base64') };
    }
    return out;
  }

  toJSON(): DeviceStateSnapshot {
    return {
      schema_version: SCHEMA_VERSION,
      signal_backend: 'signal-v2',
      noise_key_priv: this.noiseKeyPriv.toString('base64'),
      identity_key_priv: this.identityKeyPriv.toString('base64'),
      signed_pre_key_priv: this.signedPreKeyPriv.toString('base64'),
      signed_pre_key_id: this.signedPreKeyId,
      signed_pre_key_sig: this.signedPreKeySig.toString('base64'),
      registration_id: this.registrationId,
      adv_secret_key: this.advSecretKey.toString('base64'),
      device_uuid: this.deviceUuid,
      ...(this.jidUser !== undefined ? { jid_user: this.jidUser } : {}),
      ...(this.jidDevice !== undefined ? { jid_device: this.jidDevice } : {}),
      next_pre_key_id: this.nextPreKeyId,
      sessions: Object.fromEntries(this.sessions),
      peer_identities: Object.fromEntries(this.peerIdentities),
      pre_keys: this.encodePairs(this.preKeys),
      signed_pre_keys: this.encodePairs(this.signedPreKeys),
    };
  }

  saveToFile(): void {
    if (this.filePath === undefined) return;
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tempPath, JSON.stringify(this.toJSON(), null, 2), { mode: 0o600, flag: 'wx' });
      renameSync(tempPath, this.filePath);
    } finally {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    }
  }

  setAssignedIdentity(user: string, device: number): void { this.jidUser = user; this.jidDevice = device; this.saveToFile(); }
  getOurIdentity(): KeyPairBytes { const privKey = Buffer.from(this.identityKeyPriv); return { privKey, pubKey: this.backend.getPublicFromPrivateKey(privKey) }; }
  getIdentityPublicKey(): Buffer { return stripKeyPrefix(this.getOurIdentity().pubKey); }
  getSignedPreKeyPublicKey(): Buffer { return stripKeyPrefix(this.backend.getPublicFromPrivateKey(this.signedPreKeyPriv)); }
  signIdentity(message: Uint8Array): Buffer { return this.backend.calculateSignature(this.identityKeyPriv, Buffer.from(message)); }
  getOurRegistrationId(): number { return this.registrationId; }
  isTrustedIdentity(): boolean { return true; }
  loadPreKey(id: number): KeyPairBytes | undefined { return this.preKeys.get(id); }
  storePreKey(id: number, pair: KeyPairBytes, persist = true): void { this.preKeys.set(id, pair); if (persist) this.saveToFile(); }
  removePreKey(id: number): void { this.preKeys.delete(id); this.saveToFile(); }
  loadSignedPreKey(id: number): KeyPairBytes | undefined { return this.signedPreKeys.get(id); }
  storeSignedPreKey(id: number, pair: KeyPairBytes, signature: Buffer): void {
    this.signedPreKeyId = id;
    this.signedPreKeyPriv = Buffer.from(pair.privKey);
    this.signedPreKeySig = Buffer.from(signature);
    this.signedPreKeys.set(id, pair);
    this.saveToFile();
  }
  async loadSession(addressKey: string): Promise<SignalSessionRecord | undefined> {
    const raw = this.sessions.get(addressKey);
    return raw === undefined ? undefined : this.backend.deserializeSession(raw);
  }
  async storeSession(addressKey: string, record: SignalSessionRecord): Promise<void> { this.sessions.set(addressKey, record.serialize()); this.saveToFile(); }
  async deleteSession(addressKey: string): Promise<void> { this.sessions.delete(addressKey); this.saveToFile(); }
  getPeerIdentity(addressKey: string): string | undefined { return this.peerIdentities.get(addressKey); }
  setPeerIdentity(addressKey: string, identityBase64: string): void { this.peerIdentities.set(addressKey, identityBase64); this.saveToFile(); }
  allocPreKeyId(): number {
    if (this.nextPreKeyId > MAX_KEY_ID) fail('Signal prekey ID limit reached');
    const id = this.nextPreKeyId;
    this.nextPreKeyId += 1;
    return id;
  }
}

const peerLocks = new WeakMap<DeviceKeyStore, Map<string, Promise<unknown>>>();

/** Serializes async session mutations per peer address for a given `DeviceKeyStore`. */
export async function withPeerLock<T>(store: DeviceKeyStore, addressKey: string, task: () => Promise<T>): Promise<T> {
  const locks = peerLocks.get(store) ?? new Map<string, Promise<unknown>>();
  peerLocks.set(store, locks);
  const current = (locks.get(addressKey) ?? Promise.resolve()).catch(() => undefined).then(task);
  locks.set(addressKey, current);
  try { return await current; } finally { if (locks.get(addressKey) === current) locks.delete(addressKey); }
}

/** Validates key lengths and verifies the signed prekey signature against the peer identity key. */
export function validatePeerBundle(backend: SignalBackend, bundle: RawPreKeyBundle): void {
  if (!Number.isInteger(bundle.registrationId) || bundle.registrationId < 1 || bundle.identityKey.length !== 33 || bundle.signedPreKey.publicKey.length !== 33 || bundle.signedPreKey.signature.length !== 64) {
    fail('Invalid Signal prekey bundle');
  }
  if (!backend.verifySignature(Buffer.from(bundle.identityKey), Buffer.from(bundle.signedPreKey.publicKey), Buffer.from(bundle.signedPreKey.signature))) {
    fail('Invalid Signal signed prekey signature');
  }
}

/** Generates, stores, and returns `count` one-time Signal prekeys (`1..500`). */
export function generatePreKeys(store: DeviceKeyStore, backend: SignalBackend, count = 50): Array<{ readonly id: number; readonly publicKey: Buffer }> {
  if (!Number.isInteger(count) || count < 1 || count > MAX_PREKEY_BATCH) fail('Invalid Signal prekey count');
  const keys = Array.from({ length: count }, () => {
    const id = store.allocPreKeyId();
    const pair = backend.generateKeyPair();
    store.storePreKey(id, pair, false);
    return { id, publicKey: stripKeyPrefix(pair.pubKey) };
  });
  store.saveToFile();
  return keys;
}

/** Rotates, signs, stores, and returns a new Signal signed prekey. */
export function generateSignedPreKey(store: DeviceKeyStore, backend: SignalBackend): { readonly id: number; readonly publicKey: Buffer; readonly signature: Buffer } {
  if (store.signedPreKeyId >= MAX_KEY_ID) fail('Signal signed prekey id limit reached');
  const pair = backend.generateKeyPair();
  const signature = store.signIdentity(pair.pubKey);
  const id = store.signedPreKeyId + 1;
  store.storeSignedPreKey(id, pair, signature);
  return { id, publicKey: stripKeyPrefix(pair.pubKey), signature };
}

function isObjectOrFn(value: unknown): value is object {
  return isRecord(value) || typeof value === 'function';
}
function readFn(target: object, key: string): (...args: unknown[]) => unknown {
  const value: unknown = Reflect.get(target, key);
  if (typeof value !== 'function') fail(`Invalid libsignal module export: missing ${key}`);
  return (...args: unknown[]) => Reflect.apply(value, target, args);
}
function constructExport(target: object, key: string, args: readonly unknown[]): unknown {
  const ctor: unknown = Reflect.get(target, key);
  if (typeof ctor !== 'function') fail(`Invalid libsignal module export: missing ${key}`);
  return Reflect.construct(ctor, [...args]);
}
function unwrapBytes(raw: unknown, label: string): Buffer {
  if (!(raw instanceof Uint8Array)) fail(`libsignal returned non-binary ${label}`);
  return Buffer.from(raw);
}
/** Lazily loads the optional `'libsignal'` peer dependency at runtime (avoids static `TS2307`). */
export async function loadDefaultSignalBackend(moduleName = 'libsignal'): Promise<SignalBackend> {
  const specifier: string = moduleName;
  let loaded: unknown;
  try { loaded = await import(specifier); } catch (error: unknown) {
    fail(`Optional peer dependency '${specifier}' is not installed. Install '${specifier}' or inject a custom SignalBackend.`, error);
  }
  const defaultExport: unknown = isObjectOrFn(loaded) ? Reflect.get(loaded, 'default') : undefined;
  const root: unknown = isObjectOrFn(defaultExport) ? defaultExport : loaded;
  const curve: unknown = isObjectOrFn(root) ? Reflect.get(root, 'curve') : undefined;
  const sessionRecord: unknown = isObjectOrFn(root) ? Reflect.get(root, 'SessionRecord') : undefined;
  if (!isObjectOrFn(root) || !isObjectOrFn(curve) || !isObjectOrFn(sessionRecord)) {
    fail(`Loaded module '${specifier}' does not expose the expected libsignal interface`);
  }
  const generatePair = readFn(curve, 'generateKeyPair');
  const pubFromPriv = readFn(curve, 'getPublicFromPrivateKey');
  const calcSig = readFn(curve, 'calculateSignature');
  const verifySig = readFn(curve, 'verifySignature');
  const deserialize = readFn(sessionRecord, 'deserialize');
  return {
    generateKeyPair: () => {
      const pair = generatePair();
      if (!isRecord(pair)) fail('libsignal returned malformed key pair');
      return { pubKey: unwrapBytes(pair['pubKey'], 'pubKey'), privKey: unwrapBytes(pair['privKey'], 'privKey') };
    },
    getPublicFromPrivateKey: (priv) => unwrapBytes(pubFromPriv(priv), 'public key'),
    calculateSignature: (priv, msg) => unwrapBytes(calcSig(priv, msg), 'signature'),
    verifySignature: (pub, msg, sig) => verifySig(pub, msg, sig, false) === true,
    deserializeSession: (serialized) => {
      const rec = deserialize(serialized);
      if (!isRecord(rec)) fail('Invalid deserialized Signal session record');
      return { haveOpenSession: () => readFn(rec, 'haveOpenSession')() === true, serialize: () => readFn(rec, 'serialize')() };
    },
    async initOutgoingSession(store, address, bundle) {
      const builder = constructExport(root, 'SessionBuilder', [store, constructExport(root, 'ProtocolAddress', [address.name, address.deviceId])]);
      if (!isRecord(builder)) fail('Invalid SessionBuilder instance');
      await readFn(builder, 'initOutgoing')({
        registrationId: bundle.registrationId,
        identityKey: Buffer.from(bundle.identityKey),
        signedPreKey: { keyId: bundle.signedPreKey.keyId, publicKey: Buffer.from(bundle.signedPreKey.publicKey), signature: Buffer.from(bundle.signedPreKey.signature) },
        ...(bundle.preKey !== undefined ? { preKey: { keyId: bundle.preKey.keyId, publicKey: Buffer.from(bundle.preKey.publicKey) } } : {}),
      });
    },
    async encryptMessage(store, address, plaintext) {
      const cipher = constructExport(root, 'SessionCipher', [store, constructExport(root, 'ProtocolAddress', [address.name, address.deviceId])]);
      if (!isRecord(cipher)) fail('Invalid SessionCipher instance');
      const result = await readFn(cipher, 'encrypt')(Buffer.from(plaintext));
      if (!isRecord(result) || (result['type'] !== 1 && result['type'] !== 3)) fail('Unsupported Signal ciphertext payload');
      return { type: result['type'] === 3 ? 'pkmsg' : 'msg', ciphertext: unwrapBytes(result['body'], 'ciphertext') };
    },
  };
}
