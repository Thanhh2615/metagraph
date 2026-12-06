import { createHmac } from 'node:crypto';

/** Options controlling RFC 6238 TOTP code generation. */
export interface TotpOptions {
  readonly timestampMs?: number;
  readonly periodSeconds?: number;
  readonly digits?: number;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE32_LOOKUP: ReadonlyMap<string, number> = new Map(
  Array.from(BASE32_ALPHABET, (char, index) => [char, index] as const),
);

function decodeBase32(secretBase32: string): Buffer {
  const normalized = secretBase32
    .replace(/[\s-]+/g, '')
    .toUpperCase()
    .replace(/=+$/, '');
  if (normalized.length === 0) {
    throw new Error('TOTP secret must not be empty');
  }

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of normalized) {
    const code = BASE32_LOOKUP.get(char);
    if (code === undefined) {
      throw new Error(`Invalid Base32 character in TOTP secret: ${char}`);
    }
    value = ((value << 5) | code) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  if (bytes.length === 0) {
    throw new Error('TOTP secret must contain at least one full byte');
  }
  return Buffer.from(bytes);
}

function resolveTotpParams(options?: TotpOptions): {
  readonly counter: number;
  readonly digits: number;
} {
  const timestampMs = options?.timestampMs ?? Date.now();
  const periodSeconds = options?.periodSeconds ?? 30;
  const digits = options?.digits ?? 6;
  if (!Number.isFinite(timestampMs) || timestampMs < 0) {
    throw new Error('TOTP timestampMs must be a non-negative finite number');
  }
  if (!Number.isFinite(periodSeconds) || periodSeconds <= 0) {
    throw new Error('TOTP periodSeconds must be a positive finite number');
  }
  if (!Number.isInteger(digits) || digits < 1 || digits > 9) {
    throw new Error('TOTP digits must be an integer between 1 and 9');
  }
  const counter = Math.floor(timestampMs / 1000 / periodSeconds);
  if (!Number.isSafeInteger(counter) || counter < 0) {
    throw new Error('TOTP counter exceeds safe integer range');
  }
  return {
    counter,
    digits,
  };
}

function extractDynamicCode(digest: Buffer): number {
  const lastByte = digest.at(-1);
  if (lastByte === undefined) {
    throw new Error('HMAC digest is empty');
  }
  const offset = lastByte & 0x0f;
  const b0 = digest[offset];
  const b1 = digest[offset + 1];
  const b2 = digest[offset + 2];
  const b3 = digest[offset + 3];
  if (b0 === undefined || b1 === undefined || b2 === undefined || b3 === undefined) {
    throw new Error('HMAC digest is shorter than expected for dynamic truncation');
  }
  return ((b0 & 0x7f) << 24) | ((b1 & 0xff) << 16) | ((b2 & 0xff) << 8) | (b3 & 0xff);
}

/** Generates a zero-padded RFC 6238 SHA-1 TOTP code from a Base32 secret. */
export function generateTotp(secretBase32: string, options?: TotpOptions): string {
  const secret = decodeBase32(secretBase32);
  const { counter, digits } = resolveTotpParams(options);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter), 0);
  const digest = createHmac('sha1', secret).update(counterBuffer).digest();
  const binaryCode = extractDynamicCode(digest);
  const otp = binaryCode % (10 ** digits);
  return String(otp).padStart(digits, '0');
}
