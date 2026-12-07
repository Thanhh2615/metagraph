import { createDecipheriv, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import {
  encryptMobilePasswordV1,
  encryptMobilePasswordV2,
  parseMobilePasswordEnvelope,
} from '../../src/mobile/password-crypto.js';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const PRIVATE_JWK = privateKey.export({ format: 'jwk' });

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = base % modulus;
  let e = exponent;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % modulus;
    e >>= 1n;
    b = (b * b) % modulus;
  }
  return result;
}

function recoverPkcs1SessionKey(encryptedKey: Buffer): Buffer {
  const nHex = Buffer.from(PRIVATE_JWK.n ?? '', 'base64url').toString('hex');
  const dHex = Buffer.from(PRIVATE_JWK.d ?? '', 'base64url').toString('hex');
  const c = BigInt(`0x${encryptedKey.toString('hex')}`);
  const m = modPow(c, BigInt(`0x${dHex}`), BigInt(`0x${nHex}`));
  const block = Buffer.from(m.toString(16).padStart(encryptedKey.length * 2, '0'), 'hex');
  expect(block[0]).toBe(0x00);
  expect(block[1]).toBe(0x02);
  const sepIndex = block.indexOf(0x00, 2);
  expect(sepIndex).toBeGreaterThanOrEqual(10);
  return block.subarray(sepIndex + 1);
}

describe('mobile password-crypto', () => {
  it('encrypts V2 raw envelope matching binary layout, RSA PKCS1 padding, and AES-256-GCM AAD=timestamp', () => {
    const password = 's3cr3t-pass-unicode-Ω🔑';
    const timestamp = 1735689600;
    const encoded = encryptMobilePasswordV2({
      publicKey: PUBLIC_PEM,
      keyId: 42,
      password,
      timestamp,
    });

    expect(encoded.startsWith('#PWD_APP:2:1735689600:')).toBe(true);
    expect(encoded.includes('%23')).toBe(false);
    expect(encoded.includes('\\/')).toBe(false);

    const parsed = parseMobilePasswordEnvelope(encoded);
    expect(parsed.prefix).toBe('#PWD_APP');
    expect(parsed.formatVersion).toBe(2);
    expect(parsed.envelopeVersion).toBe(0x01);
    expect(parsed.keyId).toBe(42);
    expect(parsed.timestamp).toBe(timestamp);
    expect(parsed.iv.length).toBe(12);
    expect(parsed.encryptedSessionKey.length).toBe(256);
    expect(parsed.authTag.length).toBe(16);
    expect(parsed.ciphertext.length).toBe(Buffer.byteLength(password, 'utf8'));

    const sessionKey = recoverPkcs1SessionKey(parsed.encryptedSessionKey);
    expect(sessionKey.length).toBe(32);

    const decipher = createDecipheriv('aes-256-gcm', sessionKey, parsed.iv);
    decipher.setAAD(Buffer.from(String(timestamp), 'utf8'));
    decipher.setAuthTag(parsed.authTag);
    const decrypted = Buffer.concat([decipher.update(parsed.ciphertext), decipher.final()]).toString('utf8');
    expect(decrypted).toBe(password);

    const tamperedDecipher = createDecipheriv('aes-256-gcm', sessionKey, parsed.iv);
    tamperedDecipher.setAAD(Buffer.from(String(timestamp + 1), 'utf8'));
    tamperedDecipher.setAuthTag(parsed.authTag);
    expect(() => {
      tamperedDecipher.update(parsed.ciphertext);
      tamperedDecipher.final();
    }).toThrow();
  });

  it('encrypts V1 with slash escaping (\\/ ) and encodeURIComponent using custom prefix and version', () => {
    let encodedWithSlash = '';
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const candidate = encryptMobilePasswordV1({
        publicKey: PUBLIC_PEM,
        keyId: 255,
        password: `pw-${attempt}`,
        version: 4,
        timestamp: 1700000000,
        passwordPrefix: '#PWD_CUSTOM',
      });
      if (candidate.includes('%5C%2F')) {
        encodedWithSlash = candidate;
        break;
      }
    }
    expect(encodedWithSlash).not.toBe('');
    expect(encodedWithSlash.startsWith('%23PWD_CUSTOM%3A4%3A1700000000%3A')).toBe(true);
    const decoded = decodeURIComponent(encodedWithSlash);
    const payloadPart = decoded.split(':')[3] ?? '';
    expect(payloadPart).toContain('\\/');
    expect(payloadPart.replaceAll('\\/', '')).not.toContain('/');

    const parsed = parseMobilePasswordEnvelope(encodedWithSlash);
    expect(parsed.prefix).toBe('#PWD_CUSTOM');
    expect(parsed.formatVersion).toBe(4);
    expect(parsed.envelopeVersion).toBe(0x01);
    expect(parsed.keyId).toBe(255);
    expect(parsed.encryptedSessionKey.length).toBe(256);
    expect(parsed.authTag.length).toBe(16);
  });

  it('uses fresh random IV and AES session key per invocation', () => {
    const first = parseMobilePasswordEnvelope(
      encryptMobilePasswordV2({ publicKey: PUBLIC_PEM, keyId: 0, password: 'same', timestamp: 100 }),
    );
    const second = parseMobilePasswordEnvelope(
      encryptMobilePasswordV2({ publicKey: PUBLIC_PEM, keyId: 0, password: 'same', timestamp: 100 }),
    );
    expect(first.iv.equals(second.iv)).toBe(false);
    expect(first.encryptedSessionKey.equals(second.encryptedSessionKey)).toBe(false);
    expect(first.ciphertext.equals(second.ciphertext)).toBe(false);
  });

  it('rejects out-of-range keyId, invalid version/timestamp, and invalid PEM public key', () => {
    expect(() =>
      encryptMobilePasswordV2({ publicKey: PUBLIC_PEM, keyId: -1, password: 'x' }),
    ).toThrow(MetaGraphError);
    expect(() =>
      encryptMobilePasswordV2({ publicKey: PUBLIC_PEM, keyId: 256, password: 'x' }),
    ).toThrow(MetaGraphError);
    expect(() =>
      encryptMobilePasswordV2({ publicKey: PUBLIC_PEM, keyId: 1.5, password: 'x' }),
    ).toThrow(MetaGraphError);
    expect(() =>
      encryptMobilePasswordV2({ publicKey: '   ', keyId: 1, password: 'x' }),
    ).toThrow(MetaGraphError);
    expect(() =>
      encryptMobilePasswordV2({ publicKey: 'not-a-pem', keyId: 1, password: 'x' }),
    ).toThrow(MetaGraphError);
    expect(() =>
      encryptMobilePasswordV2({ publicKey: PUBLIC_PEM, keyId: 1, password: 'x', timestamp: -5 }),
    ).toThrow(MetaGraphError);
    expect(() =>
      parseMobilePasswordEnvelope(`#PWD_APP:-1:1700000000:${Buffer.alloc(40).toString('base64')}`),
    ).toThrow(/Invalid version or timestamp/);
  });
});
