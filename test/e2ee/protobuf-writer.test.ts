import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ProtoWriter,
  encodeAudioMessage,
  encodeClientPayload,
  encodeDocumentMessage,
  encodeImageMessage,
  encodeMessageApplication,
  encodeMessageTransport,
  encodeSignedIdentityList,
  encodeTextMessage,
  encodeVideoMessage,
  readLengthDelimitedField,
  type MediaFields,
} from '../../src/e2ee/index.js';

interface DecodedField {
  readonly field: number;
  readonly wire: number;
  readonly varint?: bigint;
  readonly bytes?: Buffer;
}

function decodeProtoFields(buffer: Buffer): DecodedField[] {
  const fields: DecodedField[] = [];
  let pos = 0;
  const readVarint = (): bigint => {
    let result = 0n;
    let shift = 0n;
    while (pos < buffer.length) {
      const byte = buffer[pos] ?? 0;
      pos += 1;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
    }
    throw new Error('Truncated varint');
  };
  while (pos < buffer.length) {
    const tag = readVarint();
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (wire === 0) {
      fields.push({ field, wire, varint: readVarint() });
    } else if (wire === 2) {
      const length = Number(readVarint());
      const slice = Buffer.from(buffer.subarray(pos, pos + length));
      pos += length;
      fields.push({ field, wire, bytes: slice });
    } else {
      throw new Error(`Unexpected wire type: ${wire}`);
    }
  }
  return fields;
}

function getBytesField(buffer: Buffer, field: number): Buffer {
  const found = decodeProtoFields(buffer).find((entry) => entry.field === field && entry.wire === 2);
  if (found?.bytes === undefined) {
    throw new Error(`Missing length-delimited field ${field}`);
  }
  return found.bytes;
}

function getVarintField(buffer: Buffer, field: number): bigint {
  const found = decodeProtoFields(buffer).find((entry) => entry.field === field && entry.wire === 0);
  if (found?.varint === undefined) {
    throw new Error(`Missing varint field ${field}`);
  }
  return found.varint;
}

const SAMPLE_MEDIA: MediaFields = {
  mimeType: 'image/png',
  fileSHA256: Buffer.alloc(32, 0x11),
  fileLength: 4096,
  mediaKey: Buffer.alloc(32, 0x22),
  fileEncSHA256: Buffer.alloc(32, 0x33),
  directPath: '/v/t62/sample.enc',
  objectId: 'obj-99',
  mediaKeyTimestamp: 1_700_000_000,
  caption: 'hello media',
  ptt: true,
  fileName: 'report.pdf',
};

describe('ProtoWriter', () => {
  it('encodes varint, uint64Varint, bool, bytes, and string fields accurately', () => {
    const encoded = new ProtoWriter()
      .varint(1, 300)
      .uint64Varint(2, 10_000_000_000_123n)
      .bool(3, true)
      .bool(4, false)
      .bytes(5, Buffer.from([9, 8, 7]))
      .string(6, 'salut')
      .build();

    expect(getVarintField(encoded, 1)).toBe(300n);
    expect(getVarintField(encoded, 2)).toBe(10_000_000_000_123n);
    expect(getVarintField(encoded, 3)).toBe(1n);
    expect(getVarintField(encoded, 4)).toBe(0n);
    expect(getBytesField(encoded, 5).equals(Buffer.from([9, 8, 7]))).toBe(true);
    expect(getBytesField(encoded, 6).toString('utf8')).toBe('salut');
    expect(readLengthDelimitedField(encoded, 6).toString('utf8')).toBe('salut');
  });

  it('rejects negative bigint values to prevent infinite varint loops', () => {
    expect(() => new ProtoWriter().uint64Varint(1, -1n)).toThrow(/negative/i);
  });
});

describe('e2ee protobuf message encoders', () => {
  it('encodes ClientPayload with username, deviceId, catTokenBase64, and userAgent', () => {
    const raw = encodeClientPayload({
      username: 1000123456789n,
      deviceId: 42,
      catTokenBase64: 'Q0FUX1RPS0VO',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/133.0',
    });

    expect(getVarintField(raw, 1)).toBe(1000123456789n);
    expect(getVarintField(raw, 18)).toBe(42n);
    expect(getBytesField(raw, 21).toString('utf8')).toBe('Q0FUX1RPS0VO');
    expect(getVarintField(raw, 33)).toBe(1n);
    const ua = getBytesField(raw, 5);
    expect(getBytesField(ua, 6).toString('utf8')).toBe('Mac OS X');
  });

  it('encodes text and media messages under their exact consumer content tags', () => {
    const textOuter = encodeTextMessage('Xin chao');
    const textContent = getBytesField(getBytesField(getBytesField(textOuter, 1), 1), 1);
    expect(getBytesField(textContent, 1).toString('utf8')).toBe('Xin chao');

    const imgContent = getBytesField(getBytesField(encodeImageMessage(SAMPLE_MEDIA), 1), 1);
    const imgMsg = getBytesField(imgContent, 2);
    expect(getBytesField(getBytesField(imgMsg, 2), 1).toString('utf8')).toBe('hello media');

    const vidContent = getBytesField(getBytesField(encodeVideoMessage(SAMPLE_MEDIA), 1), 1);
    const vidMsg = getBytesField(vidContent, 9);
    expect(getBytesField(getBytesField(vidMsg, 2), 1).toString('utf8')).toBe('hello media');

    const audContent = getBytesField(getBytesField(encodeAudioMessage(SAMPLE_MEDIA), 1), 1);
    const audMsg = getBytesField(audContent, 8);
    expect(getVarintField(audMsg, 2)).toBe(1n);

    const docContent = getBytesField(getBytesField(encodeDocumentMessage(SAMPLE_MEDIA), 1), 1);
    const docMsg = getBytesField(docContent, 7);
    expect(getBytesField(docMsg, 2).toString('utf8')).toBe('report.pdf');
  });

  it('encodes MessageApplication with deterministic frankingTag HMAC and optional replyTo', () => {
    const frankingKey = Buffer.alloc(32, 0x55);
    const consumer = encodeTextMessage('reply body');
    const { messageApp, frankingTag } = encodeMessageApplication(
      consumer,
      { messageId: 'mid-1', chatJid: '100.0@chat.invalid', senderJid: '200.0@chat.invalid' },
      frankingKey,
    );

    const expectedTag = createHmac('sha256', frankingKey).update(messageApp).digest();
    expect(frankingTag.equals(expectedTag)).toBe(true);

    const metadata = getBytesField(messageApp, 2);
    expect(getBytesField(metadata, 8).equals(frankingKey)).toBe(true);
    const quoted = getBytesField(metadata, 10);
    expect(getBytesField(quoted, 1).toString('utf8')).toBe('mid-1');
    expect(getBytesField(quoted, 2).toString('utf8')).toBe('100.0@chat.invalid');
    expect(getBytesField(quoted, 3).toString('utf8')).toBe('200.0@chat.invalid');
  });

  it('encodes MessageTransport with 1-15B PKCS-style padding and optional dsm metadata', () => {
    const app = Buffer.from('app-bytes');
    const transport = encodeMessageTransport({
      messageApp: app,
      dsm: { destinationJid: '100.0@chat.invalid', phash: '2:abc123' },
    });

    const payload = getBytesField(transport, 1);
    const appPayload = getBytesField(payload, 1);
    expect(getBytesField(appPayload, 1).equals(app)).toBe(true);
    expect(getVarintField(appPayload, 2)).toBe(2n);

    const protocol = getBytesField(transport, 2);
    const integral = getBytesField(protocol, 1);
    const padding = getBytesField(integral, 1);
    expect(padding.length).toBeGreaterThanOrEqual(1);
    expect(padding.length).toBeLessThanOrEqual(15);
    expect(padding.every((byte) => byte === padding.length)).toBe(true);

    const dsm = getBytesField(integral, 2);
    expect(getBytesField(dsm, 1).toString('utf8')).toBe('100.0@chat.invalid');
    expect(getBytesField(dsm, 2).toString('utf8')).toBe('2:abc123');
  });

  it('encodes signed ICDC identity list with signature field', () => {
    const idA = Buffer.alloc(32, 0x0a);
    const idB = Buffer.alloc(32, 0x0b);
    const signed = encodeSignedIdentityList(4, 1_700_000_000, [idA, idB], 1, (unsigned) =>
      Buffer.alloc(64, unsigned.length & 0xff),
    );
    const unsigned = getBytesField(signed, 1);
    const sig = getBytesField(signed, 2);
    expect(getVarintField(unsigned, 1)).toBe(4n);
    expect(getVarintField(unsigned, 4)).toBe(1n);
    expect(sig.length).toBe(64);
  });
});
