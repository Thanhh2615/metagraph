import { inflateSync } from 'node:zlib';
import { MetaGraphError } from '../core/protocol/errors.js';
import { isForbiddenKey } from '../core/utils/guard.js';
import { canonicalDeviceJid } from './delivery-journal.js';
import { parsePeerJid, samePeerDevice, toBarePeerJid, uniqueJids } from './jid.js';
import { DEFAULT_E2EE_PROFILE } from './profile.js';
import { BINARY_TAG, DEFAULT_TOKEN_DICTIONARY } from './token-dict.js';
import type { BinaryNode, BinaryNodeContent, DeviceSnapshot, RawPreKeyBundle, TokenDictionary } from './types.js';

const MAX_INFLATED_BYTES = 16 * 1024 * 1024;
const MAX_NODE_DEPTH = 64;
const COMPRESSED_FLAG = 2;

/** Configuration options for `BinaryDecoder` and `unmarshalNode`. */
export interface BinaryDecoderOptions {
  readonly dict?: TokenDictionary;
  readonly adJidDomain?: string;
  readonly maxDepth?: number;
  readonly maxInflatedBytes?: number;
}

function parseError(message: string, cause?: unknown): MetaGraphError {
  return new MetaGraphError({ category: 'parse', message, ...(cause !== undefined ? { cause } : {}) });
}

function unpackNibbleChar(value: number): string {
  if (value < 10) return String.fromCharCode(48 + value);
  if (value === 10) return '-';
  if (value === 11) return '.';
  return '';
}

function unpackHexChar(value: number): string {
  if (value < 10) return String.fromCharCode(48 + value);
  if (value < 16) return String.fromCharCode(65 + value - 10);
  return '';
}

/** Bounds-checked decoder translating tokenized binary payloads into `BinaryNode` trees. */
export class BinaryDecoder {
  private readonly dict: TokenDictionary;
  private readonly adJidDomain: string;
  private readonly maxDepth: number;
  private index = 0;

  constructor(private readonly data: Buffer, options?: BinaryDecoderOptions) {
    this.dict = options?.dict ?? DEFAULT_TOKEN_DICTIONARY;
    this.adJidDomain = options?.adJidDomain ?? DEFAULT_E2EE_PROFILE.serviceDomain;
    this.maxDepth = options?.maxDepth ?? MAX_NODE_DEPTH;
  }

  readByte(): number {
    const value = this.data[this.index];
    if (this.index >= this.data.length || value === undefined) {
      throw parseError('Unexpected EOF while reading binary node byte');
    }
    this.index += 1;
    return value;
  }

  readInt16(): number { return this.readRaw(2).readUInt16BE(0); }

  readInt20(): number {
    const raw = this.readRaw(3);
    return (((raw[0] ?? 0) & 15) << 16) + ((raw[1] ?? 0) << 8) + (raw[2] ?? 0);
  }

  readInt32(): number { return this.readRaw(4).readUInt32BE(0); }

  readRaw(length: number): Buffer {
    if (length < 0 || this.index + length > this.data.length) {
      throw parseError(`Binary node slice out of bounds (requested=${length})`);
    }
    const slice = this.data.subarray(this.index, this.index + length);
    this.index += length;
    return slice;
  }

  readListSize(tag: number): number {
    if (tag === BINARY_TAG.LIST_EMPTY) return 0;
    if (tag === BINARY_TAG.LIST_8) return this.readByte();
    if (tag === BINARY_TAG.LIST_16) return this.readInt16();
    throw parseError(`Invalid binary list size tag: ${tag}`);
  }

  readString(tag: number): string {
    if (tag >= 1 && tag < BINARY_TAG.DICTIONARY_0 && tag < this.dict.singleByte.length) {
      return this.dict.singleByte[tag] ?? '';
    }
    if (tag >= BINARY_TAG.DICTIONARY_0 && tag <= BINARY_TAG.DICTIONARY_3) {
      return this.readDoubleByteToken(tag - BINARY_TAG.DICTIONARY_0);
    }
    if (tag === BINARY_TAG.BINARY_8) return this.readRaw(this.readByte()).toString('utf8');
    if (tag === BINARY_TAG.BINARY_20) return this.readRaw(this.readInt20()).toString('utf8');
    if (tag === BINARY_TAG.BINARY_32) return this.readRaw(this.readInt32()).toString('utf8');
    if (tag === BINARY_TAG.NIBBLE_8 || tag === BINARY_TAG.HEX_8) return this.readPacked8(tag);
    throw parseError(`Invalid binary string tag: ${tag}`);
  }

  readPacked8(tag: number): string {
    const startByte = this.readByte();
    const byteLength = startByte & 127;
    const unpack = tag === BINARY_TAG.NIBBLE_8 ? unpackNibbleChar : unpackHexChar;
    let out = '';
    for (let i = 0; i < byteLength; i += 1) {
      const value = this.readByte();
      out += unpack((value & 0xf0) >> 4) + unpack(value & 0x0f);
    }
    return (startByte >> 7) !== 0 && tag === BINARY_TAG.HEX_8 ? out.slice(0, -1) : out;
  }

  readNode(depth = 0): BinaryNode {
    if (depth > this.maxDepth) throw parseError(`Binary node exceeded max nesting depth (${this.maxDepth})`);
    const listSize = this.readListSize(this.readByte());
    if (listSize === 0) throw parseError('Invalid empty binary node list');
    const tag = this.readString(this.readByte());
    const attrs: Record<string, string> = {};
    const attrCount = (listSize - 1) >> 1;
    for (let i = 0; i < attrCount; i += 1) {
      const key = this.readString(this.readByte());
      if (isForbiddenKey(key)) throw parseError(`Forbidden binary node attribute key: ${key}`);
      attrs[key] = this.readAttributeString(depth);
    }
    return listSize % 2 === 0 ? { tag, attrs, content: this.readValue(false, depth) } : { tag, attrs };
  }

  private readDoubleByteToken(dictIndex: number): string {
    const innerIndex = this.readByte();
    const bucket = this.dict.doubleByte[dictIndex];
    if (bucket === undefined) throw parseError(`Invalid double-byte dictionary index: ${dictIndex}`);
    return bucket[innerIndex] ?? '';
  }

  private readAttributeString(depth: number): string {
    const value = this.readValue(true, depth);
    if (value === null) return '';
    if (typeof value === 'string') return value;
    if (Buffer.isBuffer(value)) return value.toString('utf8');
    throw parseError('Unexpected child node list inside attribute value');
  }

  private readValue(asString: boolean, depth: number): BinaryNodeContent {
    if (depth > this.maxDepth) throw parseError(`Binary node exceeded max nesting depth (${this.maxDepth})`);
    const tag = this.readByte();
    if (tag === BINARY_TAG.LIST_EMPTY) return null;
    if (tag === BINARY_TAG.LIST_8 || tag === BINARY_TAG.LIST_16) {
      const size = this.readListSize(tag);
      return Array.from({ length: size }, () => this.readNode(depth + 1));
    }
    if (tag === BINARY_TAG.BINARY_8) return this.readBytesOrText(this.readByte(), asString);
    if (tag === BINARY_TAG.BINARY_20) return this.readBytesOrText(this.readInt20(), asString);
    if (tag === BINARY_TAG.BINARY_32) return this.readBytesOrText(this.readInt32(), asString);
    if (tag === BINARY_TAG.JID_PAIR) {
      const user = this.readAttributeString(depth + 1);
      const server = this.readAttributeString(depth + 1);
      return user.length > 0 ? `${user}@${server}` : server;
    }
    if (tag === BINARY_TAG.PEER_JID) {
      const user = this.readAttributeString(depth + 1);
      const device = this.readInt16();
      return `${user}.${device}@${this.readAttributeString(depth + 1)}`;
    }
    if (tag === BINARY_TAG.AD_JID) {
      const agent = this.readByte();
      const device = this.readByte();
      return `${this.readAttributeString(depth + 1)}.${agent}:${device}@${this.adJidDomain}`;
    }
    return this.readString(tag);
  }

  private readBytesOrText(length: number, asString: boolean): Buffer | string {
    const raw = this.readRaw(length);
    return asString ? raw.toString('utf8') : Buffer.from(raw);
  }
}

/** Decodes a framed binary stanza (`flags || payload`), inflating zlib payloads when bit 1 is set. */
export function unmarshalNode(data: Buffer, options?: BinaryDecoderOptions): BinaryNode {
  if (data.length === 0) throw parseError('Empty binary frame in unmarshalNode');
  const flags = data[0] ?? 0;
  let body = data.subarray(1);
  if ((flags & COMPRESSED_FLAG) !== 0) {
    try {
      body = inflateSync(body, { maxOutputLength: options?.maxInflatedBytes ?? MAX_INFLATED_BYTES });
    } catch (error: unknown) {
      throw parseError('Failed to inflate compressed binary node', error);
    }
  }
  return new BinaryDecoder(body, options).readNode();
}

/** Returns the first direct child `BinaryNode` matching `tag`, or `undefined` if absent. */
export function findChildNode(node: BinaryNode | null | undefined, tag: string): BinaryNode | undefined {
  if (node === null || node === undefined || !Array.isArray(node.content)) return undefined;
  return node.content.find((child) => child.tag === tag);
}

/** Finds a descendant `BinaryNode` by tag using breadth-first traversal. */
export function findDescendantNode(node: BinaryNode | null | undefined, tag: string): BinaryNode | undefined {
  if (node === null || node === undefined) return undefined;
  const queue: BinaryNode[] = [node];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (current.tag === tag) return current;
    if (Array.isArray(current.content)) queue.push(...current.content);
  }
  return undefined;
}

function readBundlePublicKey(raw: unknown): Buffer {
  if (!Buffer.isBuffer(raw) || (raw.length !== 32 && raw.length !== 33)) {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid Signal prekey bundle public key' });
  }
  return raw.length === 32 ? Buffer.concat([Buffer.from([0x05]), raw]) : Buffer.from(raw);
}

function readBundleKeyId(raw: unknown): number {
  if (!Buffer.isBuffer(raw) || raw.length < 1 || raw.length > 3) {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid Signal prekey bundle key ID' });
  }
  return raw.readUIntBE(0, raw.length);
}

/** Parses a `RawPreKeyBundle` from an `encrypt` IQ result node, asserting the recipient device JID. */
export function parsePreKeyBundleNode(
  response: BinaryNode,
  expectedJid: string,
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): RawPreKeyBundle {
  const userNode = findDescendantNode(response, 'user');
  if (userNode === undefined) {
    throw new MetaGraphError({ category: 'parse', message: `Missing user node in prekey bundle for ${expectedJid}` });
  }
  if (!samePeerDevice(userNode.attrs['jid'] ?? '', expectedJid, serverDomain)) {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid Signal prekey bundle recipient' });
  }
  const registration = findChildNode(userNode, 'registration')?.content;
  const skey = findChildNode(userNode, 'skey');
  const signature = findChildNode(skey, 'signature')?.content;
  if (!Buffer.isBuffer(registration) || registration.length !== 4 || !Buffer.isBuffer(signature) || signature.length !== 64) {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid Signal prekey bundle registration or signature' });
  }
  const oneTime = findChildNode(userNode, 'key');
  return {
    registrationId: registration.readUInt32BE(0),
    deviceId: parsePeerJid(expectedJid).device,
    identityKey: readBundlePublicKey(findChildNode(userNode, 'identity')?.content),
    signedPreKey: {
      keyId: readBundleKeyId(findChildNode(skey, 'id')?.content),
      publicKey: readBundlePublicKey(findChildNode(skey, 'value')?.content),
      signature: Buffer.from(signature),
    },
    ...(oneTime !== undefined
      ? { preKey: { keyId: readBundleKeyId(findChildNode(oneTime, 'id')?.content), publicKey: readBundlePublicKey(findChildNode(oneTime, 'value')?.content) } }
      : {}),
  };
}

function collectUserDeviceJids(
  devicesNode: BinaryNode,
  userId: string,
  serverDomain: string,
): { readonly list: string[]; readonly complete: boolean } {
  const children = Array.isArray(devicesNode.content) ? devicesNode.content : [];
  const list: string[] = [];
  let complete = true;
  for (const child of children) {
    if (child.tag !== 'device') continue;
    try { list.push(canonicalDeviceJid(`${userId}.${child.attrs['id'] ?? ''}@${serverDomain}`, serverDomain)); } catch { complete = false; }
  }
  return { list, complete };
}

/** Parses a `DeviceSnapshot` from a device discovery IQ result node. */
export function parseDeviceListNode(
  response: BinaryNode,
  requestedBareUsers: readonly string[],
  serverDomain: string = DEFAULT_E2EE_PROFILE.serverDomain,
): DeviceSnapshot {
  const usersNode = findDescendantNode(response, 'users');
  if (!Array.isArray(usersNode?.content)) return { devices: [], confirmedUsers: [] };
  const allowed = new Set(requestedBareUsers);
  const devices: string[] = [];
  const confirmedUsers: string[] = [];
  for (const userNode of usersNode.content) {
    const rawJid = userNode.attrs['jid'];
    if (userNode.tag !== 'user' || rawJid === undefined) continue;
    let bare: string;
    try { bare = toBarePeerJid(canonicalDeviceJid(rawJid, serverDomain), serverDomain); } catch { continue; }
    const devicesNode = findChildNode(userNode, 'devices');
    if (!allowed.has(bare) || devicesNode === undefined) continue;
    const collected = collectUserDeviceJids(devicesNode, parsePeerJid(bare).user, serverDomain);
    devices.push(...collected.list);
    if (collected.complete) confirmedUsers.push(bare);
  }
  return { devices: uniqueJids(devices, serverDomain), confirmedUsers: uniqueJids(confirmedUsers, serverDomain) };
}
