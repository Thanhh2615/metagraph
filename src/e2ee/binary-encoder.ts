import { MetaGraphError } from '../core/protocol/errors.js';
import { DEFAULT_E2EE_PROFILE } from './profile.js';
import {
  BINARY_TAG,
  DEFAULT_TOKEN_DICTIONARY,
  buildReverseTokenLookup,
} from './token-dict.js';
import type {
  BinaryNode,
  EncodableNodeContent,
  ReverseTokenLookup,
  TokenDictionary,
} from './types.js';

const JID_ATTRIBUTES: ReadonlySet<string> = new Set([
  'to',
  'from',
  'jid',
  'participant',
  'recipient',
  'target',
]);
const AD_USER_PATTERN = /^([^.:]+)\.(\d+):(\d+)$/;
const UNIFIED_OFFSET_MS = 3 * 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BINARY_20 = 1_048_576;
const MAX_PACKED_BYTES = 127;
const MAX_KEY_ID_24 = 16_777_215;

const DEFAULT_LOOKUP = buildReverseTokenLookup(DEFAULT_TOKEN_DICTIONARY);

/** Configuration options for binary node and stanza encoders. */
export interface BinaryEncoderOptions {
  readonly dict?: TokenDictionary;
  readonly lookup?: ReverseTokenLookup;
  readonly serverDomain?: string;
  readonly serviceDomain?: string;
  readonly iqId?: string;
}

function resolveLookup(options?: BinaryEncoderOptions): ReverseTokenLookup {
  if (options?.lookup !== undefined) return options.lookup;
  if (options?.dict !== undefined) return buildReverseTokenLookup(options.dict);
  return DEFAULT_LOOKUP;
}

function encodeListStart(size: number): Buffer {
  if (size === 0) return Buffer.from([BINARY_TAG.LIST_EMPTY]);
  if (size < 256) return Buffer.from([BINARY_TAG.LIST_8, size]);
  if (size < 65_536) {
    const out = Buffer.alloc(3);
    out[0] = BINARY_TAG.LIST_16;
    out.writeUInt16BE(size, 1);
    return out;
  }
  throw new MetaGraphError({ category: 'validation', message: `Binary node list too large: ${size}` });
}

function encodeRawBytes(raw: Buffer): Buffer {
  if (raw.length < 256) {
    return Buffer.concat([Buffer.from([BINARY_TAG.BINARY_8, raw.length]), raw]);
  }
  if (raw.length < MAX_BINARY_20) {
    const header = Buffer.alloc(4);
    header[0] = BINARY_TAG.BINARY_20;
    header[1] = (raw.length >> 16) & 0xff;
    header[2] = (raw.length >> 8) & 0xff;
    header[3] = raw.length & 0xff;
    return Buffer.concat([header, raw]);
  }
  const header = Buffer.alloc(5);
  header[0] = BINARY_TAG.BINARY_32;
  header.writeUInt32BE(raw.length, 1);
  return Buffer.concat([header, raw]);
}

function encodeTokenOrString(value: string, lookup: ReverseTokenLookup): Buffer {
  const singleToken = lookup.single.get(value);
  if (singleToken !== undefined) {
    return Buffer.from([singleToken]);
  }
  const doubleToken = lookup.double.get(value);
  if (doubleToken !== undefined) {
    return Buffer.from([BINARY_TAG.DICTIONARY_0 + doubleToken.dict, doubleToken.index]);
  }
  return encodeRawBytes(Buffer.from(value, 'utf8'));
}

function packNibbleDigit(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48;
  if (ch === '-') return 10;
  if (ch === '.') return 11;
  throw new MetaGraphError({ category: 'validation', message: `Unsupported NIBBLE_8 character: ${ch}` });
}

function packHexDigit(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  throw new MetaGraphError({ category: 'validation', message: `Unsupported HEX_8 character: ${ch}` });
}

/** Encodes a compact numeric (`nibble`) or hexadecimal (`hex`) string using `NIBBLE_8` / `HEX_8`. */
export function encodePackedString(value: string, mode: 'nibble' | 'hex'): Buffer {
  const byteLength = Math.ceil(value.length / 2);
  if (byteLength > MAX_PACKED_BYTES) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Packed ${mode} string exceeds maximum length`,
    });
  }
  const oddFlag = value.length % 2 === 1 ? 0x80 : 0;
  const tag = mode === 'nibble' ? BINARY_TAG.NIBBLE_8 : BINARY_TAG.HEX_8;
  const pack = mode === 'nibble' ? packNibbleDigit : packHexDigit;
  const pad = mode === 'nibble' ? 15 : 0;
  const out = Buffer.alloc(2 + byteLength);
  out[0] = tag;
  out[1] = oddFlag | byteLength;
  for (let i = 0; i < byteLength; i += 1) {
    const hiChar = value[i * 2] ?? '';
    const loChar = value[i * 2 + 1];
    const hi = pack(hiChar);
    const lo = loChar !== undefined ? pack(loChar) : pad;
    out[2 + i] = (hi << 4) | lo;
  }
  return out;
}

function encodePeerJidToken(userFull: string, server: string, lookup: ReverseTokenLookup): Buffer {
  const dotIdx = userFull.indexOf('.');
  const colonIdx = userFull.indexOf(':');
  const userEnd = dotIdx !== -1 ? dotIdx : colonIdx !== -1 ? colonIdx : userFull.length;
  const user = userFull.slice(0, userEnd) || userFull;
  const rawDeviceText =
    colonIdx !== -1
      ? userFull.slice(colonIdx + 1)
      : dotIdx !== -1
        ? userFull.slice(dotIdx + 1)
        : '0';
  const rawDevice = Number(rawDeviceText);
  const device = Number.isInteger(rawDevice) && rawDevice >= 0 && rawDevice <= 65_535 ? rawDevice : 0;
  const devBytes = Buffer.alloc(2);
  devBytes.writeUInt16BE(device, 0);
  return Buffer.concat([
    Buffer.from([BINARY_TAG.PEER_JID]),
    encodeTokenOrString(user, lookup),
    devBytes,
    encodeTokenOrString(server, lookup),
  ]);
}

function encodeJidToken(
  jid: string,
  lookup: ReverseTokenLookup,
  serverDomain: string,
  serviceDomain: string,
): Buffer {
  const atIdx = jid.indexOf('@');
  if (atIdx === -1) return encodeTokenOrString(jid, lookup);
  const userFull = jid.slice(0, atIdx);
  const server = jid.slice(atIdx + 1);
  if (server === serverDomain) {
    return encodePeerJidToken(userFull, server, lookup);
  }
  const adMatch = server === serviceDomain ? AD_USER_PATTERN.exec(userFull) : null;
  if (adMatch !== null) {
    const adUser = adMatch[1] ?? '';
    const agent = Number(adMatch[2]);
    const device = Number(adMatch[3]);
    if (agent >= 0 && agent <= 255 && device >= 0 && device <= 255) {
      return Buffer.concat([
        Buffer.from([BINARY_TAG.AD_JID, agent, device]),
        encodeTokenOrString(adUser, lookup),
      ]);
    }
  }
  return Buffer.concat([
    Buffer.from([BINARY_TAG.JID_PAIR]),
    userFull.length > 0 ? encodeTokenOrString(userFull, lookup) : Buffer.from([BINARY_TAG.LIST_EMPTY]),
    encodeTokenOrString(server, lookup),
  ]);
}

function encodeContentChunk(
  content: Exclude<EncodableNodeContent, undefined>,
  lookup: ReverseTokenLookup,
  options?: BinaryEncoderOptions,
): Buffer {
  if (content === null) return Buffer.from([BINARY_TAG.LIST_EMPTY]);
  if (typeof content === 'string') return encodeTokenOrString(content, lookup);
  if (Buffer.isBuffer(content)) return encodeRawBytes(content);
  const encoded = content.map((child) =>
    Buffer.isBuffer(child) ? child : encodeNode(child.tag, child.attrs, child.content, options),
  );
  return Buffer.concat([encodeListStart(encoded.length), ...encoded]);
}

/** Encodes a single XML stanza node into tokenized wire bytes (without the `0x00` frame prefix). */
export function encodeNode(
  tag: string,
  attrs: Readonly<Record<string, string>>,
  content?: EncodableNodeContent,
  options?: BinaryEncoderOptions,
): Buffer {
  const lookup = resolveLookup(options);
  const serverDomain = options?.serverDomain ?? DEFAULT_E2EE_PROFILE.serverDomain;
  const serviceDomain = options?.serviceDomain ?? DEFAULT_E2EE_PROFILE.serviceDomain;
  const entries = Object.entries(attrs);
  const hasContent = content !== undefined;
  const listSize = 1 + entries.length * 2 + (hasContent ? 1 : 0);
  const chunks: Buffer[] = [encodeListStart(listSize), encodeTokenOrString(tag, lookup)];
  for (const [key, value] of entries) {
    chunks.push(encodeTokenOrString(key, lookup));
    const asJid = value.includes('@') || JID_ATTRIBUTES.has(key);
    chunks.push(
      asJid
        ? encodeJidToken(value, lookup, serverDomain, serviceDomain)
        : encodeTokenOrString(value, lookup),
    );
  }
  if (hasContent) {
    chunks.push(encodeContentChunk(content, lookup, options));
  }
  return Buffer.concat(chunks);
}

/** Marshals a `BinaryNode` or pre-encoded node buffer with the uncompressed `0x00` prefix byte. */
export function marshalNode(node: BinaryNode | Buffer, options?: BinaryEncoderOptions): Buffer {
  const body = Buffer.isBuffer(node)
    ? node
    : encodeNode(node.tag, node.attrs, node.content, options);
  return Buffer.concat([Buffer.from([0]), body]);
}

function encodeKeyId24(keyId: number): Buffer {
  if (!Number.isInteger(keyId) || keyId < 0 || keyId > MAX_KEY_ID_24) {
    throw new MetaGraphError({ category: 'validation', message: `Invalid 24-bit key ID: ${keyId}` });
  }
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(keyId, 0);
  return Buffer.from(bytes.subarray(1));
}

/** Computes the rolling weekly unified session identifier from a Unix timestamp in milliseconds. */
export function buildUnifiedSessionId(nowMs: number = Date.now()): string {
  const shifted = (Math.trunc(nowMs) + UNIFIED_OFFSET_MS) % WEEK_MS;
  return String((shifted + WEEK_MS) % WEEK_MS);
}

/** Encodes a `<presence type="available" .../>` stanza. */
export function encodePresenceAvailable(passive?: string, options?: BinaryEncoderOptions): Buffer {
  const attrs: Record<string, string> = { type: 'available' };
  if (passive !== undefined) attrs['passive'] = passive;
  return marshalNode(encodeNode('presence', attrs, undefined, options));
}

/** Encodes the initial `<ib>` session priming stanza containing unified session, offline, and dirty nodes. */
export function encodePrimingNode(sessionId: string, options?: BinaryEncoderOptions): Buffer {
  return marshalNode(
    encodeNode(
      'ib',
      {},
      [
        encodeNode('unified_session', { id: sessionId }, undefined, options),
        encodeNode('offline', {}, undefined, options),
        encodeNode('dirty', { type: 'account_sync' }, undefined, options),
      ],
      options,
    ),
  );
}

/** Encodes an `<iq type="get" xmlns="w:p"/>` keepalive ping stanza. */
export function encodeKeepAlive(id: string, options?: BinaryEncoderOptions): Buffer {
  const to = options?.serviceDomain ?? DEFAULT_E2EE_PROFILE.serviceDomain;
  return marshalNode(encodeNode('iq', { id, to, type: 'get', xmlns: 'w:p' }, undefined, options));
}

/** Encodes an `<iq type="set" xmlns="passive">` active/passive stream control stanza. */
export function encodeSetPassive(
  id: string,
  passive: boolean,
  options?: BinaryEncoderOptions,
): Buffer {
  const to = options?.serviceDomain ?? DEFAULT_E2EE_PROFILE.serviceDomain;
  return marshalNode(
    encodeNode(
      'iq',
      { id, to, type: 'set', xmlns: 'passive' },
      [encodeNode(passive ? 'passive' : 'active', {}, undefined, options)],
      options,
    ),
  );
}

/** Encodes a generic `<iq>` stanza with attributes and optional children. */
export function encodeIq(
  attrs: Readonly<Record<string, string>>,
  children?: EncodableNodeContent,
  options?: BinaryEncoderOptions,
): Buffer {
  return marshalNode(encodeNode('iq', attrs, children, options));
}

/** Encodes an `<iq type="set" xmlns="encrypt">` prekey bundle upload stanza. */
export function encodePreKeyUpload(
  registrationId: number,
  identityPub: Buffer,
  signedPreKey: { readonly id: number; readonly pubKey: Buffer; readonly signature?: Buffer },
  preKeys: readonly { readonly id: number; readonly pubKey: Buffer }[],
  options?: BinaryEncoderOptions,
): Buffer {
  const regBytes = Buffer.alloc(4);
  regBytes.writeUInt32BE(registrationId >>> 0, 0);
  const to = options?.serviceDomain ?? DEFAULT_E2EE_PROFILE.serviceDomain;
  const id = options?.iqId ?? `pk-${Date.now()}`;
  const skeyChildren: Buffer[] = [
    encodeNode('id', {}, encodeKeyId24(signedPreKey.id), options),
    encodeNode('value', {}, signedPreKey.pubKey, options),
  ];
  if (signedPreKey.signature !== undefined) {
    skeyChildren.push(encodeNode('signature', {}, signedPreKey.signature, options));
  }
  const keyNodes = preKeys.map((pk) =>
    encodeNode(
      'key',
      {},
      [encodeNode('id', {}, encodeKeyId24(pk.id), options), encodeNode('value', {}, pk.pubKey, options)],
      options,
    ),
  );
  return encodeIq(
    { id, to, type: 'set', xmlns: 'encrypt' },
    [
      encodeNode('registration', {}, regBytes, options),
      encodeNode('type', {}, Buffer.from([0x05]), options),
      encodeNode('identity', {}, identityPub, options),
      encodeNode('list', {}, keyNodes, options),
      encodeNode('skey', {}, skeyChildren, options),
    ],
    options,
  );
}
