import { createHash } from 'node:crypto';
import { MetaGraphError } from '../core/protocol/errors.js';
import { parsePeerJid, samePeerUser } from './jid.js';
import { DEFAULT_E2EE_PROFILE, type E2EERegistrationProfile } from './profile.js';
import { encodeSignedIdentityList } from './protobuf-writer.js';
import type { BinaryNode, DeviceFailure, MessageFanout, RetryEntry } from './types.js';

/** Default retention window for outbound retry entries (30 minutes). */
export const RETRY_JOURNAL_TTL_MS = 30 * 60 * 1000;
/** Default maximum number of buffered retry entries. */
export const RETRY_JOURNAL_MAX_ENTRIES = 100;
/** Default maximum estimated RAM budget across all retry entries (4 MiB). */
export const RETRY_JOURNAL_MAX_BYTES = 4 * 1024 * 1024;

const MAX_DEVICE_ID = 65_535;
const FS_ERROR_CODE_PATTERN = /^(EACCES|EPERM|EIO|ENOSPC|ENOENT|EROFS)$/;
const REGEX_META_PATTERN = /[.*+?^${}()|[\]\\]/g;

/** Configuration options for `RetryJournal`. */
export interface RetryJournalOptions {
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

function estimateEntryBytes(id: string, entry: RetryEntry): number {
  let bytes =
    entry.messageApp.length +
    entry.frankingTag.length +
    Buffer.byteLength(id + entry.toJid, 'utf8') +
    128;
  for (const [jid, identity] of entry.identities) {
    bytes += Buffer.byteLength(jid + identity, 'utf8') + 64;
  }
  return bytes;
}

/** Bounded in-memory retry journal holding payload references only (never raw media bytes). */
export class RetryJournal {
  private readonly entries = new Map<string, RetryEntry>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(options?: RetryJournalOptions) {
    this.now = options?.now ?? Date.now;
    this.ttlMs = options?.ttlMs ?? RETRY_JOURNAL_TTL_MS;
    this.maxEntries = options?.maxEntries ?? RETRY_JOURNAL_MAX_ENTRIES;
    this.maxBytes = options?.maxBytes ?? RETRY_JOURNAL_MAX_BYTES;
  }

  get size(): number {
    this.prune();
    return this.entries.size;
  }

  get estimatedBytes(): number {
    this.prune();
    let total = 0;
    for (const [id, entry] of this.entries) {
      total += estimateEntryBytes(id, entry);
    }
    return total;
  }

  get(id: string): RetryEntry | undefined {
    this.prune();
    return this.entries.get(id);
  }

  add(id: string, entry: RetryEntry): void {
    this.entries.delete(id);
    this.entries.set(id, entry);
    this.prune();
  }

  delete(id: string): void {
    this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
  }

  private prune(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, entry] of this.entries) {
      if (entry.createdAt <= cutoff) {
        this.entries.delete(id);
      }
    }
    const sized = Array.from(this.entries, ([id, entry]) => ({
      id,
      bytes: estimateEntryBytes(id, entry),
    }));
    let totalBytes = sized.reduce((sum, item) => sum + item.bytes, 0);
    for (const item of sized) {
      if (this.entries.size <= this.maxEntries && totalBytes <= this.maxBytes) {
        break;
      }
      this.entries.delete(item.id);
      totalBytes -= item.bytes;
    }
  }
}

function escapeRegExp(literal: string): string {
  return literal.replace(REGEX_META_PATTERN, '\\$&');
}

/** Validates and normalizes a numeric peer device JID to `${user}.${device}@${serverDomain}`. */
export function canonicalDeviceJid(
  jid: string,
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): string {
  const pattern = new RegExp(`^\\d+(?:\\.0:\\d+|[.:]\\d+)?@${escapeRegExp(serverDomain)}$`);
  if (!pattern.test(jid)) {
    throw new MetaGraphError({ category: 'validation', message: `Invalid peer device JID: ${jid}` });
  }
  const parsed = parsePeerJid(jid);
  if (!Number.isSafeInteger(parsed.device) || parsed.device < 0 || parsed.device > MAX_DEVICE_ID) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Invalid peer device ID in JID: ${jid}`,
    });
  }
  return `${parsed.user}.${parsed.device}@${serverDomain}`;
}

/** Computes the order-independent `2:<base64>` participant hash across a set of device JIDs. */
export function computeParticipantHash(
  devices: readonly string[],
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): string {
  const canonical = new Set(devices.map((jid) => canonicalDeviceJid(jid, serverDomain)));
  const encoded = Array.from(canonical, (jid) => {
    const parsed = parsePeerJid(jid);
    return `${parsed.user}.0:${parsed.device}@${serverDomain}`;
  })
    .sort()
    .join('');
  return `2:${createHash('sha256').update(encoded).digest().subarray(0, 6).toString('base64')}`;
}

/** Maps a per-device discovery, session, storage, or cipher failure into a structured `DeviceFailure`. */
export function classifyDeviceFailure(jid: string, error: unknown): DeviceFailure {
  const message = error instanceof Error ? error.message : '';
  const code =
    typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined;
  if (/signature/i.test(message)) {
    return { jid, stage: 'session', code: 'INVALID_SIGNATURE' };
  }
  if (/Invalid Signal prekey bundle/i.test(message)) {
    return { jid, stage: 'session', code: 'INVALID_BUNDLE' };
  }
  if (typeof code === 'string' && FS_ERROR_CODE_PATTERN.test(code)) {
    return { jid, stage: 'session', code: 'STATE_WRITE_FAILED' };
  }
  if (/persisted|session structure|record|state/i.test(message)) {
    return { jid, stage: 'session', code: 'INVALID_STATE' };
  }
  if (/No (?:open )?session|session (?:was )?closed/i.test(message)) {
    return { jid, stage: 'session', code: 'SESSION_UNAVAILABLE' };
  }
  if (/IQ timeout|IQ error|not connected|Missing user/i.test(message)) {
    return { jid, stage: 'session', code: 'BUNDLE_UNAVAILABLE' };
  }
  return { jid, stage: 'encryption', code: 'ENCRYPTION_FAILED' };
}

const DELIVERY_RECEIPT_TYPES: ReadonlySet<string> = new Set(['', 'delivery', 'read', 'read-self']);
const MAX_RETRY_COUNT = 2;

/** Builds recipient and companion-device fanout coverage metrics for a submitted message. */
export function buildMessageFanout(
  targets: readonly string[],
  encryptedJids: readonly string[],
  recipientFailed: readonly DeviceFailure[],
  syncFailed: readonly DeviceFailure[],
  selfJid: string,
  serverDomain: string,
): MessageFanout {
  return {
    recipient: {
      expectedDeviceJids: targets.filter((j) => !samePeerUser(j, selfJid, serverDomain)),
      encryptedDeviceJids: encryptedJids.filter((j) => !samePeerUser(j, selfJid, serverDomain)),
      failedDevices: recipientFailed,
    },
    senderSync: {
      expectedDeviceJids: targets.filter((j) => samePeerUser(j, selfJid, serverDomain)),
      encryptedDeviceJids: encryptedJids.filter((j) => samePeerUser(j, selfJid, serverDomain)),
      failedDevices: syncFailed,
    },
  };
}

/** Evaluates an inbound `<receipt>` node against a `RetryEntry`, recording delivery or returning a validated retry task. */
export function evaluateReceiptNode(
  node: BinaryNode,
  entry: RetryEntry,
  selfJid: string,
  serverDomain: string,
): { readonly jid: string; readonly identity: string; readonly count: number } | undefined {
  const id = node.attrs['id'] ?? '';
  const rawJid = node.attrs['participant'] ?? node.attrs['from'];
  if (rawJid === undefined) return undefined;
  let jid: string;
  try {
    jid = canonicalDeviceJid(rawJid, serverDomain);
  } catch {
    return undefined;
  }
  const identity = entry.identities.get(jid);
  if (identity === undefined) return undefined;
  if (node.attrs['participant'] !== undefined && !samePeerUser(node.attrs['from'] ?? '', entry.toJid, serverDomain)) {
    return undefined;
  }
  if (samePeerUser(jid, selfJid, serverDomain) && node.attrs['recipient'] !== undefined && !samePeerUser(node.attrs['recipient'], entry.toJid, serverDomain)) {
    return undefined;
  }
  const receiptType = node.attrs['type'] ?? '';
  if (DELIVERY_RECEIPT_TYPES.has(receiptType)) {
    entry.delivered.add(jid);
    return undefined;
  }
  if (receiptType !== 'retry' || entry.delivered.has(jid)) return undefined;
  const retryNode = Array.isArray(node.content) ? node.content.find((child) => child.tag === 'retry') : undefined;
  const count = Number(retryNode?.attrs['count']);
  if (
    retryNode === undefined ||
    retryNode.attrs['id'] !== id ||
    Number(retryNode.attrs['v']) !== 1 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > MAX_RETRY_COUNT ||
    count <= (entry.attempts.get(jid) ?? 0)
  ) {
    return undefined;
  }
  entry.attempts.set(jid, count);
  return { jid, identity, count };
}

/** Computes the 10-byte sorted SHA-256 identity list hash (`ihash`) used in ICDC registration. */
export function computeIdentitiesHash(identities: readonly Buffer[]): Buffer {
  const hasher = createHash('sha256');
  for (const identity of [...identities].sort((a, b) => Buffer.compare(a, b))) {
    hasher.update(identity);
  }
  return hasher.digest().subarray(0, 10);
}

/** Validates a numeric or integer-string device ID strictly within `0..65535`. */
export function parseValidDeviceId(
  raw: unknown,
  label: string,
  category: 'validation' | 'parse',
): number {
  let parsed: number | undefined;
  if (typeof raw === 'number') {
    parsed = raw;
  } else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    parsed = Number(raw.trim());
  }
  if (parsed === undefined || !Number.isInteger(parsed) || parsed < 0 || parsed > MAX_DEVICE_ID) {
    throw new MetaGraphError({ category, message: `Invalid ${label}: expected integer 0..${MAX_DEVICE_ID}` });
  }
  return parsed;
}

function uintBeBase64(value: number, sliceStart: number): string {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value >>> 0, 0);
  return bytes.subarray(sliceStart).toString('base64');
}

/** Builds the URL-encoded ICDC device registration form body with a signed identity list and 10-byte `ihash`. */
export function buildIcdcRegistrationForm(input: {
  readonly reg: E2EERegistrationProfile;
  readonly userId: string;
  readonly catToken: string;
  readonly deviceUuid: string;
  readonly registrationId: number;
  readonly signedPreKeyId: number;
  readonly signedPreKeyPub: Buffer;
  readonly signedPreKeySig: Buffer;
  readonly ownIdentityPub: Buffer;
  readonly existingIdentities: readonly Buffer[];
  readonly currentSeq: number;
  readonly timestampSec: number;
  readonly signIdentity: (unsigned: Buffer) => Buffer;
}): string {
  const identities: Buffer[] = [...input.existingIdentities];
  let ownIndex = identities.findIndex((item) => Buffer.compare(item, input.ownIdentityPub) === 0);
  let nextSeq = input.currentSeq;
  if (ownIndex === -1) {
    ownIndex = identities.length;
    identities.push(input.ownIdentityPub);
    nextSeq += 1;
  }
  const signedList = encodeSignedIdentityList(
    nextSeq,
    input.timestampSec,
    identities,
    ownIndex,
    input.signIdentity,
  );
  return new URLSearchParams({
    [input.reg.userIdField]: input.userId,
    [input.reg.catTokenField]: input.catToken,
    [input.reg.appIdField]: input.reg.appId,
    [input.reg.deviceIdField]: input.deviceUuid,
    e_regid: uintBeBase64(input.registrationId, 0),
    e_keytype: Buffer.from([0x05]).toString('base64'),
    e_ident: input.ownIdentityPub.toString('base64'),
    e_skey_id: uintBeBase64(input.signedPreKeyId, 1),
    e_skey_val: input.signedPreKeyPub.toString('base64'),
    e_skey_sig: input.signedPreKeySig.toString('base64'),
    icdc_list: signedList.toString('base64'),
    icdc_ts: String(input.timestampSec),
    icdc_seq: String(nextSeq),
    ihash: computeIdentitiesHash(identities).toString('base64'),
  }).toString();
}
