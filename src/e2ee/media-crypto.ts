import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { MetaGraphError } from '../core/protocol/errors.js';
import type { HttpTransport } from '../core/transport/http-transport.js';
import { isRecord, readString } from '../core/utils/guard.js';
import { getMimeType } from '../core/utils/mime.js';
import {
  DEFAULT_E2EE_PROFILE,
  type E2EEMediaHkdfInfo,
  type E2EEWireProfile,
} from './profile.js';
import type {
  BinaryNode,
  EncryptedMediaResult,
  MediaTypeKey,
  MediaUploadConfig,
  UploadedMediaResult,
} from './types.js';

const MEDIA_KEY_BYTES = 32;
const EXPANDED_KEY_BYTES = 112;
const IV_BYTES = 16;
const CIPHER_KEY_END = 48;
const MAC_KEY_END = 80;
const MAC_TAG_BYTES = 10;
const AES_BLOCK_BYTES = 16;
const SAFE_HOST_PATTERN = /^[a-z0-9.-]+(?::\d{1,5})?$/i;

const MMS_TYPE_MAP: Readonly<Record<MediaTypeKey, string>> = {
  image: 'image',
  video: 'video',
  audio: 'ptt',
  document: 'document',
};

/** Options for `encryptE2EEMedia`. */
export interface EncryptMediaOptions {
  readonly mediaKey?: Buffer;
  readonly hkdfInfo?: E2EEMediaHkdfInfo;
}

/** Options for `decryptE2EEMedia`. */
export interface DecryptMediaOptions {
  readonly hkdfInfo?: E2EEMediaHkdfInfo;
  readonly expectedFileSha256?: Buffer;
  readonly expectedFileEncSha256?: Buffer;
}

/** Parameters for uploading an encrypted media blob through `HttpTransport.requestRaw`. */
export interface UploadEncryptedMediaParams {
  readonly host: string;
  readonly auth: string;
  readonly data: Buffer;
  readonly fileEncSHA256: Buffer;
  readonly type: MediaTypeKey;
  readonly profile?: E2EEWireProfile;
  readonly refreshConfig?: () => Promise<{ readonly host: string; readonly auth: string }>;
  readonly maxRetries?: number;
  readonly signal?: AbortSignal;
}

function assertMediaKey(mediaKey: Buffer): void {
  if (mediaKey.length !== MEDIA_KEY_BYTES) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Media key must be exactly ${MEDIA_KEY_BYTES} bytes`,
    });
  }
}

function deriveMediaKeys(
  mediaKey: Buffer,
  type: MediaTypeKey,
  hkdfInfo?: E2EEMediaHkdfInfo,
): { readonly iv: Buffer; readonly cipherKey: Buffer; readonly macKey: Buffer } {
  assertMediaKey(mediaKey);
  const info = (hkdfInfo ?? DEFAULT_E2EE_PROFILE.mediaHkdfInfo)[type];
  const expanded = Buffer.from(hkdfSync('sha256', mediaKey, '', info, EXPANDED_KEY_BYTES));
  return {
    iv: expanded.subarray(0, IV_BYTES),
    cipherKey: expanded.subarray(IV_BYTES, CIPHER_KEY_END),
    macKey: expanded.subarray(CIPHER_KEY_END, MAC_KEY_END),
  };
}

function computeMediaMac(macKey: Buffer, iv: Buffer, ciphertext: Buffer): Buffer {
  return createHmac('sha256', macKey)
    .update(iv)
    .update(ciphertext)
    .digest()
    .subarray(0, MAC_TAG_BYTES);
}

function verifyDigest(actual: Buffer, expected: Buffer, label: string): void {
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Encrypted media ${label} verification failed`,
    });
  }
}

/** Encrypts plaintext media bytes with HKDF-SHA256 (112B), AES-256-CBC, and a 10-byte HMAC-SHA256 tag. */
export function encryptE2EEMedia(
  plaintext: Buffer,
  type: MediaTypeKey,
  options?: EncryptMediaOptions,
): EncryptedMediaResult {
  const mediaKey =
    options?.mediaKey !== undefined ? Buffer.from(options.mediaKey) : randomBytes(MEDIA_KEY_BYTES);
  const { iv, cipherKey, macKey } = deriveMediaKeys(mediaKey, type, options?.hkdfInfo);
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const mac = computeMediaMac(macKey, iv, encrypted);
  const dataToUpload = Buffer.concat([encrypted, mac]);
  return {
    mediaKey,
    dataToUpload,
    fileSHA256: createHash('sha256').update(plaintext).digest(),
    fileEncSHA256: createHash('sha256').update(dataToUpload).digest(),
    fileLength: plaintext.length,
  };
}

/** Authenticates the 10-byte HMAC-SHA256 tag with `timingSafeEqual` BEFORE AES-256-CBC decryption. */
export function decryptE2EEMedia(
  encryptedWithMac: Buffer,
  mediaKey: Buffer,
  type: MediaTypeKey,
  options?: DecryptMediaOptions,
): Buffer {
  if (encryptedWithMac.length < AES_BLOCK_BYTES + MAC_TAG_BYTES) {
    throw new MetaGraphError({
      category: 'validation',
      message: 'Encrypted media payload is shorter than minimum block + MAC length',
    });
  }
  const ciphertextLength = encryptedWithMac.length - MAC_TAG_BYTES;
  if (ciphertextLength % AES_BLOCK_BYTES !== 0) {
    throw new MetaGraphError({
      category: 'validation',
      message: 'Encrypted media ciphertext length is not a multiple of 16 bytes',
    });
  }
  if (options?.expectedFileEncSha256 !== undefined) {
    verifyDigest(
      createHash('sha256').update(encryptedWithMac).digest(),
      options.expectedFileEncSha256,
      'ciphertext SHA-256',
    );
  }
  const { iv, cipherKey, macKey } = deriveMediaKeys(mediaKey, type, options?.hkdfInfo);
  const ciphertext = encryptedWithMac.subarray(0, ciphertextLength);
  const receivedMac = encryptedWithMac.subarray(ciphertextLength);
  const expectedMac = computeMediaMac(macKey, iv, ciphertext);
  if (!timingSafeEqual(receivedMac, expectedMac)) {
    throw new MetaGraphError({
      category: 'validation',
      message: 'Encrypted media MAC verification failed',
    });
  }
  const decipher = createDecipheriv('aes-256-cbc', cipherKey, iv);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  if (options?.expectedFileSha256 !== undefined) {
    verifyDigest(
      createHash('sha256').update(plaintext).digest(),
      options.expectedFileSha256,
      'plaintext SHA-256',
    );
  }
  return plaintext;
}

/** Infers the canonical MIME type and `MediaTypeKey` from a file path or filename. */
export function inferE2EEMediaType(fileName: string): {
  readonly mimeType: string;
  readonly type: MediaTypeKey;
} {
  const mimeType = getMimeType(fileName);
  if (mimeType.startsWith('image/')) return { mimeType, type: 'image' };
  if (mimeType.startsWith('video/')) return { mimeType, type: 'video' };
  if (mimeType.startsWith('audio/')) return { mimeType, type: 'audio' };
  return { mimeType, type: 'document' };
}

function assertUploadTarget(host: string, auth: string): void {
  if (auth.length === 0) {
    throw new MetaGraphError({
      category: 'validation',
      message: 'Missing media upload auth token; query media_conn before uploading media',
    });
  }
  if (host.length === 0 || !SAFE_HOST_PATTERN.test(host) || host.includes('..')) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Invalid media upload host: ${host}`,
    });
  }
  try {
    const parsed = new URL(`https://${host}`);
    if (parsed.pathname !== '/' || parsed.username !== '' || parsed.password !== '') throw new Error('invalid host');
  } catch (error: unknown) {
    throw new MetaGraphError({ category: 'validation', message: `Invalid media upload host: ${host}`, cause: error });
  }
}

function parseUploadResponseBody(body: unknown): UploadedMediaResult {
  let parsed: unknown = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch (error: unknown) {
      throw new MetaGraphError({
        category: 'parse',
        message: 'Failed to parse encrypted media upload JSON response',
        cause: error,
      });
    }
  }
  if (!isRecord(parsed)) {
    throw new MetaGraphError({
      category: 'parse',
      message: 'Unexpected non-object encrypted media upload response',
    });
  }
  const directPath = readString(parsed, 'direct_path') ?? readString(parsed, 'directPath') ?? '';
  const objectId =
    readString(parsed, 'object_id') ??
    readString(parsed, 'objectId') ??
    readString(parsed, 'objectID') ??
    '';
  return { directPath, objectId };
}

/** Uploads an encrypted media payload via `HttpTransport.requestRaw`, refreshing auth once on HTTP 401. */
export async function uploadEncryptedMedia(
  transport: Pick<HttpTransport, 'requestRaw'>,
  params: UploadEncryptedMediaParams,
): Promise<UploadedMediaResult> {
  const profile = params.profile ?? DEFAULT_E2EE_PROFILE;
  const maxRetries = Math.max(0, Math.trunc(params.maxRetries ?? 1));
  const token = params.fileEncSHA256.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  const mmsType = MMS_TYPE_MAP[params.type];
  let currentHost = params.host;
  let currentAuth = params.auth;
  assertUploadTarget(currentHost, currentAuth);

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const query = `auth=${encodeURIComponent(currentAuth)}&token=${encodeURIComponent(token)}`;
    const url = `https://${currentHost}${profile.mediaUploadPathPrefix}/${mmsType}/${token}?${query}`;
    const response = await transport.requestRaw({
      method: 'POST',
      url,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(params.data.length),
        Origin: profile.origin,
        Referer: `${profile.origin}/`,
      },
      body: params.data,
      responseType: 'text',
      ...(params.signal !== undefined ? { signal: params.signal } : {}),
    });
    if (response.status >= 200 && response.status < 300) {
      return parseUploadResponseBody(response.body);
    }
    if (response.status === 401 && attempt < maxRetries && params.refreshConfig !== undefined) {
      const refreshed = await params.refreshConfig();
      assertUploadTarget(refreshed.host, refreshed.auth);
      currentHost = refreshed.host;
      currentAuth = refreshed.auth;
      continue;
    }
    throw new MetaGraphError({
      category: response.status === 401 ? 'auth' : 'upstream',
      httpStatus: response.status,
      message: `Encrypted media upload failed with HTTP ${response.status}`,
      details: typeof response.body === 'string' ? response.body.slice(0, 300) : '',
    });
  }
  throw new MetaGraphError({
    category: 'upstream',
    message: 'Encrypted media upload failed after retries',
  });
}

const MEDIA_CONN_SKEW_MS = 60_000;

/** Returns true when a cached `media_conn` upload config lacks auth or is within its refresh skew window. */
export function isMediaUploadConfigExpired(config: MediaUploadConfig, nowMs: number = Date.now()): boolean {
  if (config.auth.length === 0) return true;
  if (config.fetchedAtMs === undefined) return false;
  const ttlSeconds = config.authTtl ?? config.ttl ?? 3600;
  return nowMs >= config.fetchedAtMs + ttlSeconds * 1000 - MEDIA_CONN_SKEW_MS;
}

/** Parses host, auth token, and TTL metadata from a `<media_conn>` IQ element. */
export function parseMediaConnNode(
  mediaConn: BinaryNode | undefined,
  defaultHost: string,
  nowMs: number = Date.now(),
): MediaUploadConfig {
  const auth = mediaConn?.attrs['auth'] ?? '';
  if (mediaConn === undefined || auth.length === 0) {
    throw new MetaGraphError({ category: 'parse', message: 'Missing media_conn host or auth token' });
  }
  const children = Array.isArray(mediaConn.content) ? mediaConn.content : [];
  const hosts = children
    .filter((child) => child.tag === 'host' && (child.attrs['hostname']?.length ?? 0) > 0)
    .map((child) => child.attrs['hostname'] ?? '');
  return {
    host: hosts.at(-1) ?? defaultHost,
    auth,
    ttl: Number(mediaConn.attrs['ttl']) || 3600,
    authTtl: Number(mediaConn.attrs['auth_ttl']) || 7200,
    fetchedAtMs: nowMs,
  };
}
