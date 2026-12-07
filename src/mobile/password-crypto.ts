import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto';
import { MetaGraphError } from '../core/protocol/errors.js';
import { DEFAULT_MOBILE_PROFILE } from './profile.js';
import type { MobilePasswordEncryptOptions, ParsedMobilePasswordEnvelope } from './types.js';

const ENVELOPE_VERSION = 0x01;
const AES_KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const HEADER_PREFIX_BYTES = 1 + 1 + GCM_IV_BYTES + 2;
const MAX_KEY_ID = 0xff;
const MAX_UINT16 = 0xffff;
const DEFAULT_FORMAT_VERSION = 2;

function validationError(message: string, cause?: unknown): MetaGraphError {
  return new MetaGraphError({
    category: 'validation',
    message,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function validateEncryptInputs(options: MobilePasswordEncryptOptions): {
  readonly publicKey: string;
  readonly keyId: number;
  readonly version: number;
  readonly timestamp: number;
  readonly prefix: string;
} {
  const publicKey = typeof options.publicKey === 'string' ? options.publicKey.trim() : '';
  if (publicKey.length === 0) {
    throw validationError('RSA publicKey must not be empty');
  }
  if (!Number.isInteger(options.keyId) || options.keyId < 0 || options.keyId > MAX_KEY_ID) {
    throw validationError(`keyId must be an integer between 0 and ${MAX_KEY_ID}`);
  }
  const version = options.version ?? DEFAULT_FORMAT_VERSION;
  if (!Number.isInteger(version) || version < 0) {
    throw validationError('Password format version must be a non-negative integer');
  }
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw validationError('Password timestamp must be a non-negative safe integer');
  }
  const prefix = (options.passwordPrefix ?? DEFAULT_MOBILE_PROFILE.passwordPrefix).trim();
  if (prefix.length === 0 || prefix.includes(':')) {
    throw validationError('passwordPrefix must be non-empty and must not contain ":"');
  }
  return { publicKey, keyId: options.keyId, version, timestamp, prefix };
}

function encryptSessionKey(publicKey: string, sessionKey: Buffer): Buffer {
  try {
    return publicEncrypt(
      {
        key: publicKey,
        padding: constants.RSA_PKCS1_PADDING,
      },
      sessionKey,
    );
  } catch (error: unknown) {
    throw validationError('Failed to encrypt session key with supplied RSA publicKey', error);
  }
}

function buildEncodedPayload(options: MobilePasswordEncryptOptions): {
  readonly prefix: string;
  readonly version: number;
  readonly timestamp: number;
  readonly base64Payload: string;
} {
  const { publicKey, keyId, version, timestamp, prefix } = validateEncryptInputs(options);
  const sessionKey = randomBytes(AES_KEY_BYTES);
  const iv = randomBytes(GCM_IV_BYTES);
  let encryptedSessionKey: Buffer;
  let ciphertext: Buffer;
  let authTag: Buffer;

  try {
    const cipher = createCipheriv('aes-256-gcm', sessionKey, iv);
    cipher.setAAD(Buffer.from(String(timestamp), 'utf8'));
    ciphertext = Buffer.concat([cipher.update(options.password, 'utf8'), cipher.final()]);
    authTag = cipher.getAuthTag();
    encryptedSessionKey = encryptSessionKey(publicKey, sessionKey);
  } finally {
    sessionKey.fill(0);
  }

  const encKeyLen = encryptedSessionKey.length;
  if (encKeyLen > MAX_UINT16 || authTag.length !== GCM_TAG_BYTES) {
    throw validationError('Encrypted password envelope components exceed valid bounds');
  }

  const totalLength = HEADER_PREFIX_BYTES + encKeyLen + GCM_TAG_BYTES + ciphertext.length;
  const packed = Buffer.alloc(totalLength);
  let offset = 0;
  packed.writeUInt8(ENVELOPE_VERSION, offset);
  offset += 1;
  packed.writeUInt8(keyId, offset);
  offset += 1;
  iv.copy(packed, offset);
  offset += GCM_IV_BYTES;
  packed.writeUInt16LE(encKeyLen, offset);
  offset += 2;
  encryptedSessionKey.copy(packed, offset);
  offset += encKeyLen;
  authTag.copy(packed, offset);
  offset += GCM_TAG_BYTES;
  ciphertext.copy(packed, offset);

  return {
    prefix,
    version,
    timestamp,
    base64Payload: packed.toString('base64'),
  };
}

/**
 * Encrypts a mobile password using the V1 wire format:
 * escapes `/` to `\/` in the Base64 payload and applies `encodeURIComponent`.
 */
export function encryptMobilePasswordV1(options: MobilePasswordEncryptOptions): string {
  const { prefix, version, timestamp, base64Payload } = buildEncodedPayload(options);
  const escaped = base64Payload.replace(/\//g, '\\/');
  return encodeURIComponent(`${prefix}:${version}:${timestamp}:${escaped}`);
}

/**
 * Encrypts a mobile password using the raw V2 wire format:
 * `<passwordPrefix>:<version>:<timestamp>:<base64>` without escaping or URL encoding.
 */
export function encryptMobilePasswordV2(options: MobilePasswordEncryptOptions): string {
  const { prefix, version, timestamp, base64Payload } = buildEncodedPayload(options);
  return `${prefix}:${version}:${timestamp}:${base64Payload}`;
}

/** Parses a V1 (URL-encoded, `\/`-escaped) or V2 (raw) mobile password envelope into binary segments. */
export function parseMobilePasswordEnvelope(encoded: string): ParsedMobilePasswordEnvelope {
  let raw = encoded;
  if (encoded.includes('%3A') || encoded.startsWith('%23')) {
    try {
      raw = decodeURIComponent(encoded);
    } catch (error: unknown) {
      throw validationError('Malformed percent-encoding in mobile password envelope', error);
    }
  }
  const parts = raw.split(':');
  if (parts.length !== 4) {
    throw validationError('Invalid mobile password envelope header');
  }
  const [prefix, versionStr, timestampStr, rawPayload] = parts;
  if (!prefix || !versionStr || !timestampStr || !rawPayload) {
    throw validationError('Incomplete mobile password envelope header');
  }
  const formatVersion = Number(versionStr);
  const timestamp = Number(timestampStr);
  if (!Number.isInteger(formatVersion) || formatVersion < 0 || !Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw validationError('Invalid version or timestamp in mobile password envelope');
  }
  const normalizedBase64 = rawPayload.replaceAll('\\/', '/');
  const buf = Buffer.from(normalizedBase64, 'base64');
  if (buf.length < HEADER_PREFIX_BYTES + GCM_TAG_BYTES) {
    throw validationError('Mobile password binary envelope is truncated');
  }
  const envelopeVersion = buf.readUInt8(0);
  const keyId = buf.readUInt8(1);
  const iv = Buffer.from(buf.subarray(2, 14));
  const encKeyLen = buf.readUInt16LE(14);
  const tagStart = HEADER_PREFIX_BYTES + encKeyLen;
  const cipherStart = tagStart + GCM_TAG_BYTES;
  if (buf.length < cipherStart) {
    throw validationError('Mobile password envelope encrypted key length exceeds buffer');
  }
  return {
    prefix,
    formatVersion,
    envelopeVersion,
    keyId,
    timestamp,
    iv,
    encryptedSessionKey: Buffer.from(buf.subarray(HEADER_PREFIX_BYTES, tagStart)),
    authTag: Buffer.from(buf.subarray(tagStart, cipherStart)),
    ciphertext: Buffer.from(buf.subarray(cipherStart)),
  };
}
