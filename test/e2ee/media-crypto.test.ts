import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { RawHttpRequestOptions } from '../../src/core/transport/http-transport.js';
import type { RawWireResponse } from '../../src/core/protocol/response-parser.js';
import {
  DEFAULT_E2EE_PROFILE,
  decryptE2EEMedia,
  encryptE2EEMedia,
  inferE2EEMediaType,
  mergeE2EEProfile,
  uploadEncryptedMedia,
  type MediaTypeKey,
} from '../../src/e2ee/index.js';

describe('e2ee media crypto', () => {
  it.each<MediaTypeKey>(['image', 'video', 'audio', 'document'])(
    'encrypts and decrypts %s payloads with matching SHA-256 hashes',
    (type) => {
      const plaintext = Buffer.from(`secret-${type}-payload-0123456789abcdef`, 'utf8');
      const mediaKey = Buffer.alloc(32, type.charCodeAt(0));
      const encrypted = encryptE2EEMedia(plaintext, type, { mediaKey });

      expect(encrypted.mediaKey.equals(mediaKey)).toBe(true);
      expect(encrypted.fileLength).toBe(plaintext.length);
      expect(encrypted.fileSHA256.equals(createHash('sha256').update(plaintext).digest())).toBe(
        true,
      );
      expect(
        encrypted.fileEncSHA256.equals(
          createHash('sha256').update(encrypted.dataToUpload).digest(),
        ),
      ).toBe(true);

      const decrypted = decryptE2EEMedia(encrypted.dataToUpload, encrypted.mediaKey, type, {
        expectedFileSha256: encrypted.fileSHA256,
        expectedFileEncSha256: encrypted.fileEncSHA256,
      });
      expect(decrypted.equals(plaintext)).toBe(true);
    },
  );

  it('supports empty plaintext and custom HKDF info overrides', () => {
    const customInfo = {
      ...DEFAULT_E2EE_PROFILE.mediaHkdfInfo,
      image: 'Custom Image Context',
    };
    const encrypted = encryptE2EEMedia(Buffer.alloc(0), 'image', { hkdfInfo: customInfo });
    expect(encrypted.dataToUpload.length).toBe(26);
    expect(() => decryptE2EEMedia(encrypted.dataToUpload, encrypted.mediaKey, 'image')).toThrow(
      /mac/i,
    );
    const plain = decryptE2EEMedia(encrypted.dataToUpload, encrypted.mediaKey, 'image', {
      hkdfInfo: customInfo,
    });
    expect(plain.length).toBe(0);
  });

  it('verifies HMAC before CBC decrypt on tampered ciphertext or MAC bytes', () => {
    const plaintext = Buffer.from('padding-oracle-defense-check', 'utf8');
    const encrypted = encryptE2EEMedia(plaintext, 'document');

    const badCiphertext = Buffer.from(encrypted.dataToUpload);
    const lastCipherByteIndex = badCiphertext.length - 11;
    badCiphertext[lastCipherByteIndex] = (badCiphertext[lastCipherByteIndex] ?? 0) ^ 0x01;
    expect(() => decryptE2EEMedia(badCiphertext, encrypted.mediaKey, 'document')).toThrow(/mac/i);

    const badMac = Buffer.from(encrypted.dataToUpload);
    badMac[badMac.length - 1] = (badMac[badMac.length - 1] ?? 0) ^ 0x80;
    expect(() => decryptE2EEMedia(badMac, encrypted.mediaKey, 'document')).toThrow(/mac/i);

    expect(() => decryptE2EEMedia(Buffer.alloc(10), encrypted.mediaKey, 'document')).toThrow();
    expect(() => decryptE2EEMedia(encrypted.dataToUpload, Buffer.alloc(16), 'document')).toThrow(
      /32 bytes/i,
    );
  });

  it('infers media category and MIME type from file names', () => {
    expect(inferE2EEMediaType('photo.png')).toEqual({ mimeType: 'image/png', type: 'image' });
    expect(inferE2EEMediaType('clip.mp4')).toEqual({ mimeType: 'video/mp4', type: 'video' });
    expect(inferE2EEMediaType('voice.ogg')).toEqual({ mimeType: 'audio/ogg', type: 'audio' });
    expect(inferE2EEMediaType('spec.pdf')).toEqual({ mimeType: 'application/pdf', type: 'document' });
  });
});

describe('uploadEncryptedMedia', () => {
  it('uploads via HttpTransport.requestRaw and refreshes auth once on HTTP 401', async () => {
    const calls: RawHttpRequestOptions[] = [];
    const requestRaw = vi.fn(async (options: RawHttpRequestOptions): Promise<RawWireResponse> => {
      calls.push(options);
      if (calls.length === 1) {
        return { status: 401, body: 'token expired' };
      }
      return {
        status: 200,
        body: JSON.stringify({ direct_path: '/v/t62/uploaded.enc', object_id: 'obj-123' }),
      };
    });
    const refreshConfig = vi.fn(async () => ({
      host: 'cdn2.example.invalid',
      auth: 'fresh-token',
    }));

    const hash = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
    const profile = mergeE2EEProfile({ mediaUploadPathPrefix: '/custom/mms' });
    const result = await uploadEncryptedMedia(
      { requestRaw },
      {
        host: 'cdn1.example.invalid',
        auth: 'stale-token',
        data: Buffer.from([1, 2, 3, 4]),
        fileEncSHA256: hash,
        type: 'audio',
        profile,
        refreshConfig,
      },
    );

    expect(result).toEqual({ directPath: '/v/t62/uploaded.enc', objectId: 'obj-123' });
    expect(refreshConfig).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toContain('https://cdn1.example.invalid/custom/mms/ptt/');
    expect(calls[0]?.url).toContain('auth=stale-token');
    expect(calls[1]?.url).toContain('https://cdn2.example.invalid/custom/mms/ptt/');
    expect(calls[1]?.url).toContain('auth=fresh-token');
    expect(calls[0]?.headers?.['Origin']).toBe(profile.origin);
  });

  it('rejects missing auth token, unsafe host strings, and unrecovered HTTP errors', async () => {
    const requestRaw = vi.fn(async (): Promise<RawWireResponse> => ({ status: 500, body: 'boom' }));
    const hash = Buffer.alloc(32, 1);

    await expect(
      uploadEncryptedMedia(
        { requestRaw },
        { host: 'cdn.example.invalid', auth: '', data: Buffer.alloc(4), fileEncSHA256: hash, type: 'image' },
      ),
    ).rejects.toThrow(/auth/i);

    await expect(
      uploadEncryptedMedia(
        { requestRaw },
        { host: 'evil.invalid/path', auth: 'tok', data: Buffer.alloc(4), fileEncSHA256: hash, type: 'image' },
      ),
    ).rejects.toThrow(/host/i);

    await expect(
      uploadEncryptedMedia(
        { requestRaw },
        { host: 'cdn.example.invalid', auth: 'tok', data: Buffer.alloc(4), fileEncSHA256: hash, type: 'image' },
      ),
    ).rejects.toThrow(/500/);
  });
});
