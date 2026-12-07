import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  diffieHellman, generateKeyPairSync, hkdfSync, timingSafeEqual, type KeyObject,
} from 'node:crypto';
import { MetaGraphError } from '../core/protocol/errors.js';
import { DEFAULT_E2EE_PROFILE } from './profile.js';
import { ProtoWriter, readLengthDelimitedField } from './protobuf-writer.js';

const SPKI_HEADER = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_HEADER = Buffer.from('302e020100300506032b656e04220420', 'hex');
const KEY_BYTES = 32;
const GCM_TAG_BYTES = 16;
const NONCE_BYTES = 12;
const FRAME_HEADER_BYTES = 3;
const ZERO_KEY_32 = Buffer.alloc(KEY_BYTES);

/** Maximum byte length representable in a 3-byte big-endian Noise frame header. */
export const MAX_NOISE_FRAME_LENGTH = 16_777_215;
/** Reserved 64-bit Noise nonce limit (`2^64 - 1`); operations fail before wrapping. */
export const MAX_NOISE_COUNTER = (1n << 64n) - 1n;
/** Empty 3-byte big-endian keepalive frame (`00 00 00`). */
export const KEEPALIVE_FRAME: Buffer = Buffer.from([0, 0, 0]);

/** Minimal duplex stream interface consumed by Noise XX handshake helpers. */
export interface NoiseStreamIo {
  send(data: Buffer): void;
  readExact(length: number): Promise<Buffer>;
}

/** Shared symmetric transport keys derived at the end of a Noise XX handshake. */
export interface NoiseSessionKeys {
  readonly sendCipher: NoiseCipher;
  readonly recvCipher: NoiseCipher;
  readonly sendKey: Buffer;
  readonly recvKey: Buffer;
}

/** Options for `performNoiseClientHandshake`. */
export interface NoiseClientHandshakeOptions {
  readonly clientStaticPrivateKey: Buffer;
  readonly clientPayload: Buffer;
  readonly pattern?: string | Buffer;
  readonly prologue?: string | Buffer;
  readonly verifyServerCertificate?: (certificate: Buffer, serverStaticKey: Buffer) => void;
}

/** Result returned by `performNoiseClientHandshake`. */
export interface NoiseClientHandshakeResult extends NoiseSessionKeys {
  readonly serverStaticKey: Buffer;
  readonly serverCertificate: Buffer;
}

/** Options for `performNoiseServerHandshake`. */
export interface NoiseServerHandshakeOptions {
  readonly serverStaticPrivateKey: Buffer;
  readonly serverCertificate: Buffer;
  readonly pattern?: string | Buffer;
  readonly prologue?: string | Buffer;
}

/** Result returned by `performNoiseServerHandshake`. */
export interface NoiseServerHandshakeResult extends NoiseSessionKeys {
  readonly clientStaticKey: Buffer;
  readonly clientPayload: Buffer;
}

/** Options for `NoiseFrameReader`. */
export interface NoiseFrameReaderOptions {
  readonly maxFrameLength?: number;
  readonly includeKeepalive?: boolean;
}

function fail(category: 'validation' | 'parse' | 'auth', message: string, cause?: unknown): never {
  throw new MetaGraphError({ category, message, ...(cause !== undefined ? { cause } : {}) });
}

function assertKeyLength(key: Buffer, label: string): void {
  if (key.length !== KEY_BYTES) fail('validation', `${label} must be exactly 32 bytes`);
}

function toPrivateKeyObject(raw: Buffer): KeyObject {
  assertKeyLength(raw, 'X25519 private key');
  return createPrivateKey({ key: Buffer.concat([PKCS8_HEADER, raw]), format: 'der', type: 'pkcs8' });
}

function toPublicKeyObject(raw: Buffer): KeyObject {
  assertKeyLength(raw, 'X25519 public key');
  return createPublicKey({ key: Buffer.concat([SPKI_HEADER, raw]), format: 'der', type: 'spki' });
}

function toLatin1Buffer(value: string | Buffer): Buffer {
  return Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value, 'latin1');
}

/** Generates a raw 32-byte X25519 key pair using Node built-in crypto. */
export function generateX25519KeyPair(): { readonly privateKey: Buffer; readonly publicKey: Buffer } {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  return {
    privateKey: Buffer.from(privDer.subarray(privDer.length - KEY_BYTES)),
    publicKey: Buffer.from(pubDer.subarray(pubDer.length - KEY_BYTES)),
  };
}

/** Derives a raw 32-byte X25519 public key from a raw 32-byte private key via PKCS8/SPKI DER. */
export function deriveX25519PublicKey(privateKeyRaw: Buffer): Buffer {
  const pubDer = createPublicKey(toPrivateKeyObject(privateKeyRaw)).export({ type: 'spki', format: 'der' });
  return Buffer.from(pubDer.subarray(pubDer.length - KEY_BYTES));
}

/** Computes X25519 Diffie-Hellman shared secret and rejects all-zero low-order outputs. */
export function computeX25519SharedSecret(privateKeyRaw: Buffer, publicKeyRaw: Buffer): Buffer {
  let shared: Buffer;
  try {
    shared = diffieHellman({ privateKey: toPrivateKeyObject(privateKeyRaw), publicKey: toPublicKeyObject(publicKeyRaw) });
  } catch (error: unknown) {
    fail('validation', 'X25519 shared secret rejected: low-order or invalid public key', error);
  }
  if (timingSafeEqual(shared, ZERO_KEY_32)) {
    fail('validation', 'X25519 shared secret rejected: low-order all-zero point');
  }
  return shared;
}

/** Builds a 12-byte Noise AES-GCM nonce (`00 00 00 00` + 8-byte big-endian counter). */
export function buildNoiseNonce(counter: bigint): Buffer {
  if (counter < 0n || counter >= MAX_NOISE_COUNTER) fail('validation', 'Noise AES-GCM nonce counter overflow');
  const nonce = Buffer.alloc(NONCE_BYTES);
  nonce.writeBigUInt64BE(counter, 4);
  return nonce;
}

/** Stateful AES-256-GCM cipher maintaining a monotonic 64-bit big-endian Noise counter. */
export class NoiseCipher {
  private readonly key: Buffer;
  private counter: bigint;

  constructor(key: Buffer, initialCounter = 0n) {
    assertKeyLength(key, 'Noise cipher key');
    if (initialCounter < 0n || initialCounter > MAX_NOISE_COUNTER) fail('validation', 'Invalid initial Noise counter');
    this.key = Buffer.from(key);
    this.counter = initialCounter;
  }

  getCounter(): bigint { return this.counter; }

  encrypt(plaintext: Buffer, aad?: Buffer): Buffer {
    const nonce = buildNoiseNonce(this.counter);
    this.counter += 1n;
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    if (aad !== undefined) cipher.setAAD(aad);
    return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  }

  decrypt(ciphertext: Buffer, aad?: Buffer): Buffer {
    if (ciphertext.length < GCM_TAG_BYTES) fail('parse', 'Noise ciphertext shorter than 16-byte tag');
    const nonce = buildNoiseNonce(this.counter);
    const body = ciphertext.subarray(0, ciphertext.length - GCM_TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', this.key, nonce);
    if (aad !== undefined) decipher.setAAD(aad);
    decipher.setAuthTag(ciphertext.subarray(ciphertext.length - GCM_TAG_BYTES));
    const plaintext = Buffer.concat([decipher.update(body), decipher.final()]);
    this.counter += 1n;
    return plaintext;
  }
}

/** Noise symmetric state implementing SHA-256 transcript hashing, HKDF chaining, and key splitting. */
export class NoiseHandshake {
  private hash: Buffer;
  private chainingKey: Buffer;
  private cipher: NoiseCipher | null = null;

  constructor(
    pattern: string | Buffer = DEFAULT_E2EE_PROFILE.noisePattern,
    prologue: string | Buffer = DEFAULT_E2EE_PROFILE.noisePrologue,
  ) {
    const bytes = toLatin1Buffer(pattern);
    this.hash = bytes.length <= KEY_BYTES ? Buffer.concat([bytes, Buffer.alloc(KEY_BYTES - bytes.length)]) : createHash('sha256').update(bytes).digest();
    this.chainingKey = Buffer.from(this.hash);
    this.mixHash(toLatin1Buffer(prologue));
  }

  mixHash(data: Buffer): void {
    this.hash = createHash('sha256').update(this.hash).update(data).digest();
  }

  mixKey(inputKeyMaterial: Buffer): void {
    const expanded = Buffer.from(hkdfSync('sha256', inputKeyMaterial, this.chainingKey, '', 64));
    this.chainingKey = Buffer.from(expanded.subarray(0, 32));
    this.cipher = new NoiseCipher(expanded.subarray(32, 64));
  }

  mixDh(privateKey: Buffer, publicKey: Buffer): void {
    this.mixKey(computeX25519SharedSecret(privateKey, publicKey));
  }

  encryptAndHash(plaintext: Buffer): Buffer {
    if (this.cipher === null) fail('validation', 'No key set in Noise handshake');
    const encrypted = this.cipher.encrypt(plaintext, this.hash);
    this.mixHash(encrypted);
    return encrypted;
  }

  decryptAndHash(ciphertext: Buffer): Buffer {
    if (this.cipher === null) fail('validation', 'No key set in Noise handshake');
    const plaintext = this.cipher.decrypt(ciphertext, this.hash);
    this.mixHash(ciphertext);
    return plaintext;
  }

  split(): { readonly sendKey: Buffer; readonly recvKey: Buffer } {
    const expanded = Buffer.from(hkdfSync('sha256', Buffer.alloc(0), this.chainingKey, Buffer.alloc(0), 64));
    return { sendKey: Buffer.from(expanded.subarray(0, 32)), recvKey: Buffer.from(expanded.subarray(32, 64)) };
  }
}

/** Prefixes a payload with a 3-byte big-endian length header (`00 00 00` for empty keepalives). */
export function encodeNoiseFrame(payload: Buffer): Buffer {
  if (payload.length > MAX_NOISE_FRAME_LENGTH) fail('validation', 'Noise frame exceeds 3-byte length limit');
  const header = Buffer.alloc(FRAME_HEADER_BYTES);
  header.writeUIntBE(payload.length, 0, FRAME_HEADER_BYTES);
  return payload.length === 0 ? header : Buffer.concat([header, payload]);
}

/** Incremental parser for 3-byte big-endian length-prefixed Noise frames and `00 00 00` keepalives. */
export class NoiseFrameReader {
  private readonly maxFrameLength: number;
  private readonly includeKeepalive: boolean;
  private buffer: Buffer = Buffer.alloc(0);
  private keepalives = 0;

  constructor(options?: NoiseFrameReaderOptions) {
    this.maxFrameLength = options?.maxFrameLength ?? MAX_NOISE_FRAME_LENGTH;
    this.includeKeepalive = options?.includeKeepalive ?? false;
  }

  get pendingBytes(): number { return this.buffer.length; }
  get keepaliveCount(): number { return this.keepalives; }
  clear(): void { this.buffer = Buffer.alloc(0); }

  push(chunk: Buffer): Buffer[] {
    if (chunk.length > 0) {
      this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
    }
    const frames: Buffer[] = [];
    while (this.buffer.length >= FRAME_HEADER_BYTES) {
      const length = this.buffer.readUIntBE(0, FRAME_HEADER_BYTES);
      if (length > this.maxFrameLength) {
        this.clear();
        fail('parse', `Noise frame length ${length} exceeds max ${this.maxFrameLength}`);
      }
      if (this.buffer.length < FRAME_HEADER_BYTES + length) break;
      const frame = Buffer.from(this.buffer.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + length));
      this.buffer = this.buffer.subarray(FRAME_HEADER_BYTES + length);
      this.collectFrame(frame, frames);
    }
    return frames;
  }

  private collectFrame(frame: Buffer, target: Buffer[]): void {
    if (frame.length === 0) {
      this.keepalives += 1;
      if (this.includeKeepalive) target.push(frame);
      return;
    }
    target.push(frame);
  }
}

async function readFramed(io: NoiseStreamIo): Promise<Buffer> {
  const header = await io.readExact(FRAME_HEADER_BYTES);
  return io.readExact(header.readUIntBE(0, FRAME_HEADER_BYTES));
}

/** Executes the 3-message `Noise_XX_25519_AESGCM_SHA256` handshake as initiator (client). */
export async function performNoiseClientHandshake(
  io: NoiseStreamIo,
  options: NoiseClientHandshakeOptions,
): Promise<NoiseClientHandshakeResult> {
  const prologue = toLatin1Buffer(options.prologue ?? DEFAULT_E2EE_PROFILE.noisePrologue);
  const state = new NoiseHandshake(options.pattern ?? DEFAULT_E2EE_PROFILE.noisePattern, prologue);
  const eph = generateX25519KeyPair();
  state.mixHash(eph.publicKey);
  const hello = new ProtoWriter().bytes(2, new ProtoWriter().bytes(1, eph.publicKey).build()).build();
  io.send(Buffer.concat([prologue, encodeNoiseFrame(hello)]));

  const serverHello = readLengthDelimitedField(await readFramed(io), 3);
  const serverEph = readLengthDelimitedField(serverHello, 1);
  state.mixHash(serverEph);
  state.mixDh(eph.privateKey, serverEph);
  const serverStaticKey = state.decryptAndHash(readLengthDelimitedField(serverHello, 2));
  state.mixDh(eph.privateKey, serverStaticKey);
  eph.privateKey.fill(0);
  const serverCertificate = state.decryptAndHash(readLengthDelimitedField(serverHello, 3));
  options.verifyServerCertificate?.(serverCertificate, serverStaticKey);

  const encStatic = state.encryptAndHash(deriveX25519PublicKey(options.clientStaticPrivateKey));
  state.mixDh(options.clientStaticPrivateKey, serverEph);
  const encPayload = state.encryptAndHash(options.clientPayload);
  const finish = new ProtoWriter().bytes(1, encStatic).bytes(2, encPayload).build();
  io.send(encodeNoiseFrame(new ProtoWriter().bytes(4, finish).build()));

  const { sendKey, recvKey } = state.split();
  return { sendCipher: new NoiseCipher(sendKey), recvCipher: new NoiseCipher(recvKey), sendKey, recvKey, serverStaticKey, serverCertificate };
}

/** Executes the 3-message `Noise_XX_25519_AESGCM_SHA256` handshake as responder (server). */
export async function performNoiseServerHandshake(
  io: NoiseStreamIo,
  options: NoiseServerHandshakeOptions,
): Promise<NoiseServerHandshakeResult> {
  const prologue = toLatin1Buffer(options.prologue ?? DEFAULT_E2EE_PROFILE.noisePrologue);
  const receivedPrologue = await io.readExact(prologue.length);
  if (!timingSafeEqual(receivedPrologue, prologue)) fail('auth', 'Noise prologue mismatch');
  const state = new NoiseHandshake(options.pattern ?? DEFAULT_E2EE_PROFILE.noisePattern, prologue);
  const clientEph = readLengthDelimitedField(readLengthDelimitedField(await readFramed(io), 2), 1);
  state.mixHash(clientEph);

  const serverEph = generateX25519KeyPair();
  state.mixHash(serverEph.publicKey);
  state.mixDh(serverEph.privateKey, clientEph);
  const encStatic = state.encryptAndHash(deriveX25519PublicKey(options.serverStaticPrivateKey));
  state.mixDh(options.serverStaticPrivateKey, clientEph);
  const encCert = state.encryptAndHash(options.serverCertificate);
  const hello = new ProtoWriter().bytes(1, serverEph.publicKey).bytes(2, encStatic).bytes(3, encCert).build();
  io.send(encodeNoiseFrame(new ProtoWriter().bytes(3, hello).build()));

  const finish = readLengthDelimitedField(await readFramed(io), 4);
  const clientStaticKey = state.decryptAndHash(readLengthDelimitedField(finish, 1));
  state.mixDh(serverEph.privateKey, clientStaticKey);
  serverEph.privateKey.fill(0);
  const clientPayload = state.decryptAndHash(readLengthDelimitedField(finish, 2));

  const keys = state.split();
  return {
    sendCipher: new NoiseCipher(keys.recvKey),
    recvCipher: new NoiseCipher(keys.sendKey),
    sendKey: keys.recvKey,
    recvKey: keys.sendKey,
    clientStaticKey,
    clientPayload,
  };
}
