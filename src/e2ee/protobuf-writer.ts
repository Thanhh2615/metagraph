import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { MetaGraphError } from '../core/protocol/errors.js';
import { DEFAULT_E2EE_PROFILE } from './profile.js';
import type { ClientPayloadOptions, MediaFields, ReplyToMeta } from './types.js';

const DEFAULT_PLATFORM_ID = 32;
const CONSUMER_MESSAGE_VERSION = 1;
const APPLICATION_TRANSPORT_VERSION = 2;
const FRANKING_KEY_BYTES = 32;
const MAX_VARINT_SHIFT = 56;

function encodeVarint32(value: number): Buffer {
  const bytes: number[] = [];
  let current = value >>> 0;
  while (current > 127) {
    bytes.push((current & 0x7f) | 0x80);
    current >>>= 7;
  }
  bytes.push(current);
  return Buffer.from(bytes);
}

function encodeVarint64(value: bigint): Buffer {
  if (value < 0n) {
    throw new MetaGraphError({
      category: 'validation',
      message: 'uint64Varint cannot encode negative bigint values',
    });
  }
  const bytes: number[] = [];
  let current = value;
  while (current > 127n) {
    bytes.push(Number((current & 0x7fn) | 0x80n));
    current >>= 7n;
  }
  bytes.push(Number(current));
  return Buffer.from(bytes);
}

function readVarintAt(data: Buffer, offset: number): { readonly value: number; readonly next: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < data.length) {
    const byte = data[pos];
    pos += 1;
    if (byte === undefined || shift > MAX_VARINT_SHIFT) {
      break;
    }
    result += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos };
    }
    shift += 7;
  }
  throw new MetaGraphError({ category: 'parse', message: 'Truncated or overflowed protobuf varint' });
}

/** Extracts the first length-delimited (wire type 2) value matching `targetField`. */
export function readLengthDelimitedField(data: Buffer, targetField: number): Buffer {
  let pos = 0;
  while (pos < data.length) {
    const tag = readVarintAt(data, pos);
    pos = tag.next;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value & 0x07;
    if (wire === 0) {
      pos = readVarintAt(data, pos).next;
      continue;
    }
    if (wire !== 2) {
      throw new MetaGraphError({ category: 'parse', message: `Unsupported protobuf wire type: ${wire}` });
    }
    const len = readVarintAt(data, pos);
    pos = len.next;
    if (pos + len.value > data.length) {
      throw new MetaGraphError({ category: 'parse', message: 'Truncated protobuf length-delimited field' });
    }
    if (field === targetField) {
      return Buffer.from(data.subarray(pos, pos + len.value));
    }
    pos += len.value;
  }
  throw new MetaGraphError({
    category: 'parse',
    message: `Field ${targetField} not found in protobuf payload`,
  });
}

/** Minimal zero-dependency protobuf wire writer supporting varints and length-delimited fields. */
export class ProtoWriter {
  private readonly chunks: Buffer[] = [];

  private pushHeader(fieldNum: number, wireType: number): void {
    this.chunks.push(encodeVarint32((fieldNum << 3) | wireType));
  }

  varint(fieldNum: number, value: number): this {
    this.pushHeader(fieldNum, 0);
    this.chunks.push(encodeVarint32(value));
    return this;
  }

  uint64Varint(fieldNum: number, value: bigint): this {
    this.pushHeader(fieldNum, 0);
    this.chunks.push(encodeVarint64(value));
    return this;
  }

  bool(fieldNum: number, value: boolean): this {
    return this.varint(fieldNum, value ? 1 : 0);
  }

  bytes(fieldNum: number, data: Uint8Array): this {
    const raw = Buffer.from(data);
    this.pushHeader(fieldNum, 2);
    this.chunks.push(encodeVarint32(raw.length), raw);
    return this;
  }

  string(fieldNum: number, value: string): this {
    return this.bytes(fieldNum, Buffer.from(value, 'utf8'));
  }

  build(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

function inferOsName(userAgent: string): string {
  if (userAgent.includes('Windows')) return 'Windows';
  if (userAgent.includes('Linux')) return 'Linux';
  if (userAgent.includes('Macintosh')) return 'Mac OS X';
  return 'Windows';
}

/** Encodes the protobuf `ClientPayload` sent inside Noise handshake message 3 (`ClientFinish`). */
export function encodeClientPayload(options: ClientPayloadOptions): Buffer {
  const appVersion = new ProtoWriter().varint(1, 301).varint(2, 0).varint(3, 2).build();
  const userAgentText = options.userAgent ?? DEFAULT_E2EE_PROFILE.userAgent;
  const osName = options.osName ?? inferOsName(userAgentText);
  const userAgent = new ProtoWriter()
    .varint(1, options.platformId ?? DEFAULT_PLATFORM_ID)
    .bytes(2, appVersion)
    .string(3, '000')
    .string(4, '000')
    .string(5, '')
    .string(6, osName)
    .string(7, 'Chrome')
    .string(8, '')
    .varint(10, 3)
    .string(11, 'en')
    .string(12, 'en')
    .build();

  const writer = new ProtoWriter()
    .uint64Varint(1, options.username)
    .bool(3, false)
    .bytes(5, userAgent)
    .varint(12, 1)
    .varint(13, 1)
    .varint(18, options.deviceId)
    .varint(20, 1);

  if (options.catTokenBase64 !== undefined && options.catTokenBase64.length > 0) {
    writer.bytes(21, Buffer.from(options.catTokenBase64, 'utf8'));
  }
  writer.bytes(22, options.userAgentBytes ?? Buffer.from(userAgentText, 'utf8'));
  writer.bool(33, true);
  return writer.build();
}

/** Wraps a consumer content payload inside the nested consumer application envelope. */
function wrapConsumerContent(tag: number, inner: Buffer): Buffer {
  const content = new ProtoWriter().bytes(tag, inner).build();
  const payload = new ProtoWriter().bytes(1, content).build();
  return new ProtoWriter().bytes(1, payload).build();
}

/** Encodes a plain-text consumer message protobuf. */
export function encodeTextMessage(text: string): Buffer {
  return wrapConsumerContent(1, new ProtoWriter().string(1, text).build());
}

function encodeCommonMediaSubProtocol(media: MediaFields): Buffer {
  const timestamp = media.mediaKeyTimestamp ?? Math.floor(Date.now() / 1000);
  const integral = new ProtoWriter()
    .bytes(1, media.fileSHA256)
    .bytes(2, media.mediaKey)
    .bytes(3, media.fileEncSHA256)
    .string(4, media.directPath)
    .uint64Varint(5, BigInt(Math.max(0, Math.trunc(timestamp))))
    .build();

  const ancillary = new ProtoWriter()
    .uint64Varint(1, BigInt(Math.max(0, Math.trunc(media.fileLength))))
    .string(2, media.mimeType);
  if (media.objectId !== undefined && media.objectId.length > 0) {
    ancillary.string(4, media.objectId);
  }
  const transport = new ProtoWriter().bytes(1, integral).bytes(2, ancillary.build()).build();
  const payload = new ProtoWriter()
    .bytes(1, new ProtoWriter().bytes(1, transport).build())
    .bytes(2, Buffer.alloc(0))
    .build();
  return new ProtoWriter().bytes(1, payload).varint(2, CONSUMER_MESSAGE_VERSION).build();
}

/** Encodes an image consumer message protobuf (content tag 2). */
export function encodeImageMessage(media: MediaFields): Buffer {
  const writer = new ProtoWriter().bytes(1, encodeCommonMediaSubProtocol(media));
  if (media.caption !== undefined && media.caption.length > 0) {
    writer.bytes(2, new ProtoWriter().string(1, media.caption).build());
  }
  return wrapConsumerContent(2, writer.build());
}

/** Encodes a video consumer message protobuf (content tag 9). */
export function encodeVideoMessage(media: MediaFields): Buffer {
  const writer = new ProtoWriter().bytes(1, encodeCommonMediaSubProtocol(media));
  if (media.caption !== undefined && media.caption.length > 0) {
    writer.bytes(2, new ProtoWriter().string(1, media.caption).build());
  }
  return wrapConsumerContent(9, writer.build());
}

/** Encodes an audio/voice consumer message protobuf (content tag 8). */
export function encodeAudioMessage(media: MediaFields): Buffer {
  const writer = new ProtoWriter().bytes(1, encodeCommonMediaSubProtocol(media));
  if (media.ptt === true) {
    writer.bool(2, true);
  }
  return wrapConsumerContent(8, writer.build());
}

/** Encodes a document attachment consumer message protobuf (content tag 7). */
export function encodeDocumentMessage(media: MediaFields): Buffer {
  const writer = new ProtoWriter().bytes(1, encodeCommonMediaSubProtocol(media));
  if (media.fileName !== undefined && media.fileName.length > 0) {
    writer.string(2, media.fileName);
  }
  return wrapConsumerContent(7, writer.build());
}

/** Encodes a `MessageApplication` envelope with a 32-byte franking key, HMAC-SHA256 tag, and optional reply quote. */
export function encodeMessageApplication(
  consumerApplicationBytes: Buffer,
  replyTo?: ReplyToMeta,
  frankingKeyInput?: Buffer,
): { readonly messageApp: Buffer; readonly frankingKey: Buffer; readonly frankingTag: Buffer } {
  if (frankingKeyInput !== undefined && frankingKeyInput.length !== FRANKING_KEY_BYTES) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Franking key must be ${FRANKING_KEY_BYTES} bytes`,
    });
  }
  const frankingKey = frankingKeyInput !== undefined ? Buffer.from(frankingKeyInput) : randomBytes(FRANKING_KEY_BYTES);
  const subProtocol = new ProtoWriter()
    .bytes(1, consumerApplicationBytes)
    .varint(2, CONSUMER_MESSAGE_VERSION)
    .build();
  const payloadSubProto = new ProtoWriter().varint(1, 0).bytes(2, subProtocol).build();
  const appPayload = new ProtoWriter().bytes(4, payloadSubProto).build();

  const metadata = new ProtoWriter().bytes(8, frankingKey).varint(9, 0);
  if (replyTo !== undefined) {
    const quoted = new ProtoWriter()
      .string(1, replyTo.messageId)
      .string(2, replyTo.chatJid)
      .string(3, replyTo.senderJid ?? replyTo.chatJid)
      .build();
    metadata.bytes(10, quoted);
  }

  const messageApp = new ProtoWriter().bytes(1, appPayload).bytes(2, metadata.build()).build();
  const frankingTag = createHmac('sha256', frankingKey).update(messageApp).digest();
  return { messageApp, frankingKey, frankingTag };
}

/** Encodes a `MessageTransport` frame with 1-15 bytes of padding and optional DSM sync routing metadata. */
export function encodeMessageTransport(options: {
  readonly messageApp?: Buffer;
  readonly dsm?: { readonly destinationJid: string; readonly phash: string };
  readonly padding?: Buffer;
}): Buffer {
  const padLength = options.padding !== undefined ? options.padding.length : randomInt(1, 16);
  const padding = options.padding ?? Buffer.alloc(padLength, padLength);
  const integral = new ProtoWriter().bytes(1, padding);
  if (options.dsm !== undefined) {
    const dsmMessage = new ProtoWriter()
      .string(1, options.dsm.destinationJid)
      .string(2, options.dsm.phash)
      .build();
    integral.bytes(2, dsmMessage);
  }
  const protocol = new ProtoWriter().bytes(1, integral.build()).bytes(2, Buffer.alloc(0)).build();
  const transport = new ProtoWriter();
  if (options.messageApp !== undefined) {
    const appPayload = new ProtoWriter()
      .bytes(1, options.messageApp)
      .varint(2, APPLICATION_TRANSPORT_VERSION)
      .build();
    transport.bytes(1, new ProtoWriter().bytes(1, appPayload).varint(3, 0).build());
  }
  return transport.bytes(2, protocol).build();
}

/** Encodes and signs an ICDC device identity list protobuf for device registration. */
export function encodeSignedIdentityList(
  sequence: number,
  timestampSec: number,
  identities: readonly Buffer[],
  ownIndex: number,
  sign: (unsigned: Buffer) => Buffer,
): Buffer {
  const listWriter = new ProtoWriter()
    .varint(1, sequence)
    .uint64Varint(2, BigInt(Math.max(0, Math.trunc(timestampSec))));
  for (const identity of identities) {
    listWriter.bytes(3, identity);
  }
  listWriter.varint(4, ownIndex);
  const unsigned = listWriter.build();
  const signature = sign(unsigned);
  return new ProtoWriter().bytes(1, unsigned).bytes(2, signature).build();
}

/** Dispatches a media attachment to its category-specific protobuf consumer encoder. */
export function encodeMediaMessage(type: 'image' | 'video' | 'audio' | 'document', media: MediaFields): Buffer {
  if (type === 'video') return encodeVideoMessage(media);
  if (type === 'audio') return encodeAudioMessage(media);
  if (type === 'document') return encodeDocumentMessage(media);
  return encodeImageMessage(media);
}
