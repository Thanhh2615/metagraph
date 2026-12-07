import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DeviceKeyStore,
  RETRY_JOURNAL_MAX_BYTES,
  RETRY_JOURNAL_MAX_ENTRIES,
  RETRY_JOURNAL_TTL_MS,
  RetryJournal,
  canonicalDeviceJid,
  classifyDeviceFailure,
  computeParticipantHash,
  generatePreKeys,
  generateSignedPreKey,
  loadDefaultSignalBackend,
  validatePeerBundle,
  type RetryEntry,
  type SignalBackend,
} from '../../src/e2ee/index.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'metagraph-e2ee-store-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function createTestSignalBackend(): SignalBackend {
  const pubFromPriv = (priv: Buffer): Buffer =>
    Buffer.concat([Buffer.from([0x05]), createHash('sha256').update(priv).digest()]);
  const sign = (priv: Buffer, msg: Buffer): Buffer => {
    const pub = pubFromPriv(priv);
    const macA = createHmac('sha256', pub).update(msg).digest();
    const macB = createHmac('sha256', pub).update(macA).digest();
    return Buffer.concat([macA, macB]);
  };
  return {
    generateKeyPair() {
      const privKey = randomBytes(32);
      return { privKey, pubKey: pubFromPriv(privKey) };
    },
    getPublicFromPrivateKey: pubFromPriv,
    calculateSignature: sign,
    verifySignature(pubKey, msg, signature) {
      const macA = createHmac('sha256', pubKey).update(msg).digest();
      const macB = createHmac('sha256', pubKey).update(macA).digest();
      return signature.equals(Buffer.concat([macA, macB]));
    },
    deserializeSession(serialized) {
      const open = typeof serialized === 'object' && serialized !== null;
      return { haveOpenSession: () => open, serialize: () => serialized };
    },
    async initOutgoingSession(store, address, bundle) {
      const key = `${address.name}.${address.deviceId}`;
      await store.storeSession(key, {
        haveOpenSession: () => true,
        serialize: () => ({ registrationId: bundle.registrationId, open: true }),
      });
      store.setPeerIdentity(key, Buffer.from(bundle.identityKey).toString('base64'));
    },
    async encryptMessage(_store, _address, plaintext) {
      return { type: 'pkmsg', ciphertext: Buffer.from(plaintext) };
    },
  };
}

function makeEntry(createdAt: number, payloadBytes = 32): RetryEntry {
  return {
    toJid: '10042.0@chat.invalid',
    messageApp: Buffer.alloc(payloadBytes, 0x11),
    frankingTag: Buffer.alloc(32, 0x22),
    identities: new Map([['10042.1@chat.invalid', 'aWRlbnRpdHk=']]),
    attempts: new Map(),
    delivered: new Set(),
    createdAt,
    timestamp: Math.floor(createdAt / 1000),
  };
}

describe('RetryJournal', () => {
  it('enforces 30m TTL, max 100 entries, and max 4 MB byte budget', () => {
    expect(RETRY_JOURNAL_TTL_MS).toBe(30 * 60 * 1000);
    expect(RETRY_JOURNAL_MAX_ENTRIES).toBe(100);
    expect(RETRY_JOURNAL_MAX_BYTES).toBe(4 * 1024 * 1024);

    let clock = 1_000_000;
    const journal = new RetryJournal({ now: () => clock });
    journal.add('m-old', makeEntry(clock));
    clock += RETRY_JOURNAL_TTL_MS - 1;
    expect(journal.get('m-old')).toBeDefined();
    clock += 1;
    expect(journal.get('m-old')).toBeUndefined();

    for (let i = 0; i < 105; i += 1) {
      journal.add(`id-${i}`, makeEntry(clock, 16));
    }
    expect(journal.size).toBe(100);
    expect(journal.get('id-0')).toBeUndefined();
    expect(journal.get('id-4')).toBeUndefined();
    expect(journal.get('id-5')).toBeDefined();
    expect(journal.get('id-104')).toBeDefined();

    const byteJournal = new RetryJournal({ now: () => clock, maxBytes: 1024 });
    byteJournal.add('a', makeEntry(clock, 400));
    byteJournal.add('b', makeEntry(clock, 400));
    expect(byteJournal.get('a')).toBeUndefined();
    expect(byteJournal.get('b')).toBeDefined();
    byteJournal.add('huge', makeEntry(clock, 2048));
    expect(byteJournal.get('huge')).toBeUndefined();
  });
});

describe('canonicalDeviceJid, computeParticipantHash, and classifyDeviceFailure', () => {
  it('canonicalizes valid JIDs across dot, colon, and agent forms and rejects invalid ones', () => {
    expect(canonicalDeviceJid('10042@chat.invalid')).toBe('10042.0@chat.invalid');
    expect(canonicalDeviceJid('10042.3@chat.invalid')).toBe('10042.3@chat.invalid');
    expect(canonicalDeviceJid('10042:3@chat.invalid')).toBe('10042.3@chat.invalid');
    expect(canonicalDeviceJid('10042.0:3@chat.invalid')).toBe('10042.3@chat.invalid');
    expect(canonicalDeviceJid('10042.2@a.b.invalid', 'a.b.invalid')).toBe('10042.2@a.b.invalid');

    expect(() => canonicalDeviceJid('10042.2@axb.invalid', 'a.b.invalid')).toThrow();
    expect(() => canonicalDeviceJid('10042.70000@chat.invalid')).toThrow();
    expect(() => canonicalDeviceJid('10042:0:3@chat.invalid')).toThrow();
    expect(() => canonicalDeviceJid('alice.1@chat.invalid')).toThrow();
  });

  it('computes order-independent deduplicated participant hashes', () => {
    const h1 = computeParticipantHash([
      '200.2@chat.invalid',
      '100:1@chat.invalid',
      '100.0:1@chat.invalid',
    ]);
    const h2 = computeParticipantHash(['100.1@chat.invalid', '200.2@chat.invalid']);
    expect(h1).toBe(h2);
    const expected =
      '2:' +
      createHash('sha256')
        .update('100.0:1@chat.invalid200.0:2@chat.invalid')
        .digest()
        .subarray(0, 6)
        .toString('base64');
    expect(h1).toBe(expected);
  });

  it('classifies per-device session, storage, and encryption errors', () => {
    expect(classifyDeviceFailure('1.0@chat.invalid', new Error('Invalid signature')).code).toBe(
      'INVALID_SIGNATURE',
    );
    expect(
      classifyDeviceFailure('1.0@chat.invalid', new Error('Invalid Signal prekey bundle')).code,
    ).toBe('INVALID_BUNDLE');
    expect(classifyDeviceFailure('1.0@chat.invalid', Object.assign(new Error('io'), { code: 'EACCES' })).code).toBe(
      'STATE_WRITE_FAILED',
    );
    expect(classifyDeviceFailure('1.0@chat.invalid', new Error('corrupted persisted state')).code).toBe(
      'INVALID_STATE',
    );
    expect(classifyDeviceFailure('1.0@chat.invalid', new Error('No open session')).code).toBe(
      'SESSION_UNAVAILABLE',
    );
    expect(classifyDeviceFailure('1.0@chat.invalid', new Error('IQ timeout')).code).toBe(
      'BUNDLE_UNAVAILABLE',
    );
    expect(classifyDeviceFailure('1.0@chat.invalid', new Error('unexpected cipher boom'))).toEqual({
      jid: '1.0@chat.invalid',
      stage: 'encryption',
      code: 'ENCRYPTION_FAILED',
    });
  });
});

describe('DeviceKeyStore and lazy signal backend', () => {
  it('persists schema_version 2 atomically without temp leftovers and reloads cleanly', async () => {
    const backend = createTestSignalBackend();
    const dir = createTempDir();
    const filePath = join(dir, 'device.json');

    const created = DeviceKeyStore.fromFile(filePath, backend);
    created.setAssignedIdentity('10042', 9);
    const preKeys = generatePreKeys(created, backend, 3);
    const spk = generateSignedPreKey(created, backend);
    await backend.initOutgoingSession(
      created,
      { name: '20099', deviceId: 1 },
      {
        registrationId: 77,
        deviceId: 1,
        identityKey: created.getOurIdentity().pubKey,
        signedPreKey: {
          keyId: spk.id,
          publicKey: Buffer.concat([Buffer.from([0x05]), spk.publicKey]),
          signature: spk.signature,
        },
      },
    );
    expect(preKeys).toHaveLength(3);
    expect(readdirSync(dir)).toEqual(['device.json']);

    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    expect(raw['schema_version']).toBe(2);
    expect(raw['jid_user']).toBe('10042');
    expect(raw['jid_device']).toBe(9);

    const reloaded = DeviceKeyStore.fromFile(filePath, backend);
    expect(reloaded.registrationId).toBe(created.registrationId);
    expect(reloaded.deviceUuid).toBe(created.deviceUuid);
    expect(reloaded.signedPreKeyId).toBe(spk.id);
    expect(reloaded.loadPreKey(preKeys[0]?.id ?? 0)).toBeDefined();
    expect((await reloaded.loadSession('20099.1'))?.haveOpenSession()).toBe(true);

    const peerBundle = {
      registrationId: 55,
      deviceId: 2,
      identityKey: created.getOurIdentity().pubKey,
      signedPreKey: {
        keyId: spk.id,
        publicKey: Buffer.concat([Buffer.from([0x05]), spk.publicKey]),
        signature: spk.signature,
      },
    };
    expect(() => validatePeerBundle(backend, peerBundle)).not.toThrow();

    const tampered = { ...raw, signed_pre_key_sig: Buffer.alloc(64, 0).toString('base64') };
    writeFileSync(filePath, JSON.stringify(tampered), 'utf8');
    expect(() => DeviceKeyStore.fromFile(filePath, backend)).toThrow(/signature/i);

    writeFileSync(filePath, '{not-valid-json', 'utf8');
    expect(() => DeviceKeyStore.fromFile(filePath, backend)).toThrow(/parse/i);
  });

  it('loads a class-based SessionRecord libsignal module via lazy runtime import', async () => {
    const dir = createTempDir();
    const modPath = join(dir, 'fake-libsignal.mjs');
    writeFileSync(
      modPath,
      [
        'import { createHash, createHmac, randomBytes } from "node:crypto";',
        'const pub = (priv) => Buffer.concat([Buffer.from([5]), createHash("sha256").update(priv).digest()]);',
        'const sig = (priv, msg) => {',
        '  const k = pub(priv); const a = createHmac("sha256", k).update(msg).digest();',
        '  return Buffer.concat([a, createHmac("sha256", k).update(a).digest()]);',
        '};',
        'export const curve = {',
        '  generateKeyPair() { const privKey = randomBytes(32); return { privKey, pubKey: pub(privKey) }; },',
        '  getPublicFromPrivateKey: pub,',
        '  calculateSignature: sig,',
        '  verifySignature(pubKey, msg, signature) {',
        '    const a = createHmac("sha256", pubKey).update(msg).digest();',
        '    return Buffer.from(signature).equals(Buffer.concat([a, createHmac("sha256", pubKey).update(a).digest()]));',
        '  },',
        '};',
        'export class SessionRecord {',
        '  constructor(data) { this.data = data; }',
        '  static deserialize(raw) { return new SessionRecord(raw); }',
        '  haveOpenSession() { return Boolean(this.data?.open); }',
        '  serialize() { return this.data; }',
        '}',
        'export class ProtocolAddress {',
        '  constructor(name, deviceId) { this.name = name; this.deviceId = deviceId; }',
        '  toString() { return `${this.name}.${this.deviceId}`; }',
        '}',
        'export class SessionBuilder {',
        '  constructor(store, addr) { this.store = store; this.addr = addr; }',
        '  async initOutgoing(bundle) { await this.store.storeSession(this.addr.toString(), new SessionRecord({ open: true, reg: bundle.registrationId })); }',
        '}',
        'export class SessionCipher {',
        '  constructor(store, addr) { this.store = store; this.addr = addr; }',
        '  async encrypt(pt) { return { type: 3, body: Buffer.from(pt) }; }',
        '}',
      ].join('\n'),
      'utf8',
    );
    const loaded = await loadDefaultSignalBackend(pathToFileURL(modPath).href);
    const store = DeviceKeyStore.createInMemory(loaded);
    const spk = generateSignedPreKey(store, loaded);
    await loaded.initOutgoingSession(
      store,
      { name: '30001', deviceId: 2 },
      {
        registrationId: 12,
        deviceId: 2,
        identityKey: store.getOurIdentity().pubKey,
        signedPreKey: {
          keyId: spk.id,
          publicKey: Buffer.concat([Buffer.from([5]), spk.publicKey]),
          signature: spk.signature,
        },
      },
    );
    expect((await store.loadSession('30001.2'))?.haveOpenSession()).toBe(true);
    const encrypted = await loaded.encryptMessage(store, { name: '30001', deviceId: 2 }, Buffer.from('ok'));
    expect(encrypted.type).toBe('pkmsg');
    expect(encrypted.ciphertext.toString('utf8')).toBe('ok');
  });

  it('throws a clear MetaGraphError validation error when optional libsignal is missing', async () => {
    await expect(loadDefaultSignalBackend('nonexistent-libsignal-module-for-test')).rejects.toMatchObject({
      category: 'validation',
    });
  });
});
