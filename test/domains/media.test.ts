import FormData from 'form-data';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios, { AxiosHeaders, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { mergeWireProfile } from '../../src/core/protocol/wire-profile.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import type { PageDriver } from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import { HttpTransport } from '../../src/core/transport/http-transport.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import type { OperationSpec } from '../../src/registry/types.js';
import relayFlagsDoc from '../../registry/presets/relay-flags.json' with { type: 'json' };
import postsManifestDoc from '../../registry/web/posts.json' with { type: 'json' };
import type { DomainContext } from '../../src/domains/_shared/context.js';
import {
  receiveVideoUpload,
  startVideoUpload,
  transferVideoBytes,
} from '../../src/domains/media/chunk-transfer.js';
import { readSafeMediaFile } from '../../src/domains/media/file-guard.js';
import { UploadApi } from '../../src/api/content.api.js';
import {
  toBusinessPhotoAttachments,
  toPhotoAttachments,
  uploadCheckpointMedia,
  uploadPhoto,
} from '../../src/domains/media/photo-uploader.js';
import {
  checkCopyrightPrecheck,
  downloadMediaFromUrl,
  isMediaUrlExpired,
  resolveRedirectUrl,
  uploadAttachmentsWithRefresh,
  toVideoAttachments,
  uploadVideo,
} from '../../src/domains/media/video-uploader.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metagraph-media-test-'));
  tempDirs.push(dir);
  return dir;
}

function createMediaTestContext(adapterImpl: AxiosAdapter, customProfile = mergeWireProfile()) {
  const adapter = vi.fn<AxiosAdapter>(adapterImpl);
  const client = axios.create({ adapter });
  const http = new HttpTransport({ axiosInstance: client, profile: customProfile, baseRetryDelayMs: 0 });
  const session = new SessionStore({
    profile: customProfile,
    cookies: [
      { name: customProfile.cookies.userId, value: '1000111222' },
      { name: customProfile.cookies.activeActorId, value: '1000111222' },
    ],
    fetcher: async () => ({
      tokens: {
        csrfToken: 'csrf-tok-123',
        lsdToken: 'lsd-tok-456',
        rev: '101',
        hsi: '999',
        hasteSession: 'hs-1',
      },
    }),
  });
  const ctx: DomainContext = {
    executor: {
      execute: async () => {
        throw new Error('Executor unused in photo test');
      },
    },
    profile: customProfile,
    session,
    http,
  };
  return { adapter, ctx, profile: customProfile };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('domains/media/file-guard', () => {
  it('reads a regular media file with SHA-256 digest and MIME mapping', async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, 'sample-photo.png');
    const content = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await writeFile(filePath, content);

    const safe = await readSafeMediaFile(filePath, {
      allowedMimePrefixes: ['image/'],
    });

    expect(safe.fileName).toBe('sample-photo.png');
    expect(safe.extension).toBe('png');
    expect(safe.mimeType).toBe('image/png');
    expect(safe.size).toBe(content.byteLength);
    expect(safe.bytes.equals(content)).toBe(true);
    expect(safe.sha256).toBe(createHash('sha256').update(content).digest('hex'));
  });

  it('rejects symlinks, directories, empty files, oversized files, and MIME mismatches', async () => {
    const dir = await makeTempDir();
    const realFile = join(dir, 'clip.mp4');
    await writeFile(realFile, Buffer.from('0123456789'));

    const subDir = join(dir, 'nested');
    await mkdir(subDir);
    await expect(readSafeMediaFile(subDir)).rejects.toMatchObject({
      name: 'MetaGraphError',
      category: 'validation',
    });

    const emptyFile = join(dir, 'empty.jpg');
    await writeFile(emptyFile, Buffer.alloc(0));
    await expect(readSafeMediaFile(emptyFile)).rejects.toMatchObject({
      category: 'validation',
    });

    await expect(
      readSafeMediaFile(realFile, { maxBytes: 4 }),
    ).rejects.toMatchObject({
      category: 'validation',
    });

    await expect(
      readSafeMediaFile(realFile, { allowedMimePrefixes: ['image/'] }),
    ).rejects.toMatchObject({
      category: 'validation',
    });

    const linkPath = join(dir, 'link.mp4');
    let symlinkCreated = false;
    try {
      await symlink(realFile, linkPath);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      await expect(readSafeMediaFile(linkPath)).rejects.toThrow(MetaGraphError);
      await expect(readSafeMediaFile(linkPath)).rejects.toMatchObject({
        category: 'validation',
      });
    }
  });
});

describe('domains/media/photo-uploader', () => {
  it('uploads feed/comment photos with fallback, business photos, and builds attachments', async () => {
    const dir = await makeTempDir();
    const photoPath = join(dir, 'cover.jpg');
    await writeFile(photoPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01]));

    const requests: InternalAxiosRequestConfig[] = [];
    const customProfile = mergeWireProfile({ formKeys: { waterfallApp: 'custom_app' } });
    const { ctx } = createMediaTestContext(async (config) => {
      requests.push(config);
      const url = config.url ?? '';
      if (url.includes('/ajax/react_composer/attachments/photo/upload/') && requests.length <= 2) {
        const body =
          requests.length === 1
            ? 'for (;;);{"payload":{}}'
            : '<!doctype html><html><body>Interstitial</body></html>';
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: body, config };
      }
      if (url.includes('/ajax/ufi/upload/')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: 'for (;;);{"payload":{"media_id":"777888"}}',
          config,
        };
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        data: 'for (;;);{"payload":{"photoID":"999001","imageSrc":"https://cdn.example.invalid/pic.jpg"}}',
        config,
      };
    }, customProfile);

    const feedPhoto = await uploadPhoto(ctx, { filePath: photoPath, caption: 'Launch day' });
    expect(feedPhoto.photoId).toBe('777888');
    expect(feedPhoto.target).toBe('feed');
    expect(feedPhoto.caption).toBe('Launch day');
    expect(requests).toHaveLength(3);
    expect(requests[0]?.url).toContain(customProfile.origins.upload);
    expect(requests[1]?.url).toContain(customProfile.origins.web);
    expect(requests[1]?.url).toContain(customProfile.paths.photoUpload);
    expect(requests[2]?.url).toContain(customProfile.paths.commentUpload);
    expect(requests[0]?.headers.get('sec-fetch-site')).toBe('same-site');
    expect(requests[1]?.headers.get('sec-fetch-site')).toBe('same-origin');
    expect(requests[2]?.headers.get('Origin')).toBe(customProfile.origins.web);

    const ufiBodyRaw = requests[2]?.data;
    const ufiBody =
      ufiBodyRaw instanceof FormData ? ufiBodyRaw.getBuffer().toString('utf8') : String(ufiBodyRaw ?? '');
    expect(ufiBody).toContain('name="file"');
    expect(ufiBody).not.toContain('name="farr"');

    const bizPhoto = await uploadPhoto(ctx, { filePath: photoPath, target: 'business' });
    expect(bizPhoto.photoId).toBe('999001');
    expect(bizPhoto.imageUrl).toBe('https://cdn.example.invalid/pic.jpg');
    const bizBodyRaw = requests[3]?.data;
    const bizBody =
      bizBodyRaw instanceof FormData
        ? bizBodyRaw.getBuffer().toString('utf8')
        : Buffer.isBuffer(bizBodyRaw)
          ? bizBodyRaw.toString('utf8')
          : String(bizBodyRaw ?? '');
    expect(bizBody).toContain('name="farr"');
    expect(bizBody).toContain('name="profile_id"');
    expect(bizBody).toContain('name="upload_id"');
    expect(bizBody).toContain('custom_app');

    expect(toPhotoAttachments([feedPhoto])).toEqual([
      { photo: { id: '777888', message: { text: 'Launch day' } } },
    ]);
    expect(toBusinessPhotoAttachments([bizPhoto])).toEqual([
      {
        photo: {
          id: '999001',
          photo_link_metadata: { link: { external: { url: 'https://cdn.example.invalid/pic.jpg' } } },
        },
      },
    ]);
  });

  it('uploads checkpoint verification media and throws clear MetaGraphError on failures', async () => {
    const dir = await makeTempDir();
    const idPhoto = join(dir, 'verify.png');
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    await writeFile(idPhoto, bytes);

    const seen: InternalAxiosRequestConfig[] = [];
    const { ctx } = createMediaTestContext(async (config) => {
      seen.push(config);
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        data: 'for (;;);{"h":"checkpoint_handle_abc"}',
        config,
      };
    });

    const res = await uploadCheckpointMedia(ctx, { filePath: idPhoto });
    expect(res.handle).toBe('checkpoint_handle_abc');
    expect(res.mimeType).toBe('image/png');
    expect(seen[0]?.url).toContain('/ajax/checkpoint/media/upload/');
    expect(Buffer.isBuffer(seen[0]?.data)).toBe(true);

    const missingHttpCtx: DomainContext = { executor: ctx.executor };
    await expect(uploadPhoto(missingHttpCtx, { filePath: idPhoto })).rejects.toMatchObject({
      category: 'validation',
    });

    const emptyRespCtx = createMediaTestContext(async (config) => ({
      status: 200,
      statusText: 'OK',
      headers: new AxiosHeaders(),
      data: '{"payload":{}}',
      config,
    }));
    await expect(uploadCheckpointMedia(emptyRespCtx.ctx, { filePath: idPhoto })).rejects.toMatchObject({
      category: 'upstream',
    });
  });
});

async function createRealExecutorMediaContext(
  adapterImpl: AxiosAdapter,
  customProfile = mergeWireProfile(),
) {
  const adapter = vi.fn<AxiosAdapter>(adapterImpl);
  const client = axios.create({ adapter });
  const http = new HttpTransport({ axiosInstance: client, profile: customProfile, baseRetryDelayMs: 0 });
  const session = new SessionStore({
    profile: customProfile,
    cookies: [
      { name: customProfile.cookies.userId, value: '1000111222' },
      { name: customProfile.cookies.activeActorId, value: '1000111222' },
    ],
    fetcher: async () => ({
      tokens: {
        csrfToken: 'csrf-tok-123',
        lsdToken: 'lsd-tok-456',
        rev: '101',
        hsi: '999',
        hasteSession: 'hs-1',
      },
    }),
  });
  const registry = await OperationRegistry.create({
    bundled: {
      presets: relayFlagsDoc.presets,
      operations: postsManifestDoc.operations as Record<string, OperationSpec>,
    },
  });
  const executor = new GraphExecutor({ registry, session, httpTransport: http, profile: customProfile });
  const ctx: DomainContext = { executor, profile: customProfile, session, http };
  return { adapter, ctx, profile: customProfile, registry };
}

describe('domains/media/chunk-transfer and video-uploader', () => {
  it('runs unified 3-step resumable video transfer with WireProfile paths/formKeys and retries missing h once', async () => {
    const customProfile = mergeWireProfile({
      paths: {
        videoUploadStart: '/custom/video/start/',
        videoUploadTransferPrefix: '/custom/video/xfer/',
        videoUploadReceive: '/custom/video/receive/',
      },
      formKeys: {
        videoChunkField: 'custom_chunk_field',
      },
    });

    const dir = await makeTempDir();
    const videoPath = join(dir, 'demo.mp4');
    const videoBytes = Buffer.from('FAKE_MP4_STREAM_PAYLOAD');
    await writeFile(videoPath, videoBytes);

    let transferPosts = 0;
    const calls: Array<{ method: string; url: string; body: unknown }> = [];
    const { ctx } = await createRealExecutorMediaContext(async (config) => {
      const url = config.url ?? '';
      const method = (config.method ?? 'get').toUpperCase();
      calls.push({ method, url, body: config.data });

      if (url.includes('/api/graphql/')) {
        const bodyStr = String(config.data ?? '');
        if (bodyStr.includes('ComposerVideoUploaderConfigQuery')) {
          return {
            status: 200,
            statusText: 'OK',
            headers: new AxiosHeaders(),
            data: JSON.stringify({
              data: {
                viewer: {
                  video_uploader_config: JSON.stringify({ resumable_service_name: 'rupload' }),
                },
              },
            }),
            config,
          };
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { video_create: { id: '555666777' } } }),
          config,
        };
      }
      if (url.includes('/custom/video/start/')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: 'for (;;);{"payload":{"video_id":"555666777"}}',
          config,
        };
      }
      if (url.includes('/custom/video/xfer/') && method === 'GET') {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: '{"offset":0}', config };
      }
      if (url.includes('/custom/video/xfer/') && method === 'POST') {
        transferPosts += 1;
        if (transferPosts === 1) {
          return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: '{}', config };
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: '{"h":"receipt_handle_line1\\nreceipt_line2"}',
          config,
        };
      }
      if (url.includes('/custom/video/receive/')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: 'for (;;);{"payload":{"success":true}}',
          config,
        };
      }
      return { status: 404, statusText: 'Not Found', headers: new AxiosHeaders(), data: '', config };
    }, customProfile);

    const session = await startVideoUpload(ctx, {
      size: videoBytes.byteLength,
      extension: 'mp4',
      source: 'reel_composer',
      entryPoint: 'permalink',
    });
    expect(session.videoId).toBe('555666777');

    const progressEvents: number[] = [];
    const receipt = await transferVideoBytes(ctx, session, videoBytes, {
      handshakeDelayMs: 0,
      retryDelayMs: 0,
      onProgress: (p) => progressEvents.push(p.percent),
    });
    expect(receipt.attempts).toBe(2);
    expect(receipt.handle).toBe('receipt_handle_line1\nreceipt_line2');
    expect(receipt.transferUrl).toContain('https://rupload.example.invalid/custom/video/xfer/');
    expect(progressEvents).toEqual([100]);

    const finalId = await receiveVideoUpload(ctx, session, receipt.handle);
    expect(finalId).toBe('555666777');

    const receiveCall = calls.find((c) => c.url.includes('/custom/video/receive/'));
    expect(String(receiveCall?.body ?? '')).toContain('custom_chunk_field=');

    const commentResult = await uploadVideo(ctx, {
      filePath: videoPath,
      kind: 'comment',
      handshakeDelayMs: 0,
      retryDelayMs: 0,
    });
    expect(commentResult.videoId).toBe('555666777');
    expect(commentResult.kind).toBe('comment');
    expect(toVideoAttachments([commentResult])).toEqual([
      { video: { id: '555666777', notify_when_processed: true } },
    ]);
  });

  it('polls copyright precheck fast with configurable pollIntervalMs/maxPolls', async () => {
    let pollCount = 0;
    const { ctx } = await createRealExecutorMediaContext(async (config) => {
      pollCount += 1;
      const payload =
        pollCount < 2
          ? { data: { video: { copyright_precheck_progress: { percentage: 40 } } } }
          : {
              data: {
                video: {
                  if_copyright_precheck_is_finished: true,
                  copyright_precheck_progress: { percentage: 100 },
                },
              },
            };
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify(payload), config };
    });

    const clearRes = await checkCopyrightPrecheck(ctx, '888999', { pollIntervalMs: 0, maxPolls: 3 });
    expect(clearRes).toEqual({ status: 'clear', percentage: 100, hasEarlyViolation: false });
    expect(pollCount).toBe(2);

    const warnCtx = await createRealExecutorMediaContext(async (config) => ({
      status: 200,
      statusText: 'OK',
      headers: new AxiosHeaders(),
      data: JSON.stringify({
        data: {
          video: {
            copyright_precheck_progress: {
              percentage: 25,
              early_return_result: { found_early_violation: true },
            },
          },
        },
      }),
      config,
    }));
    const warnRes = await checkCopyrightPrecheck(warnCtx.ctx, '888999', { pollIntervalMs: 1, maxPolls: 2 });
    expect(warnRes).toEqual({ status: 'warning', percentage: 25, hasEarlyViolation: true });
  });

  it('downloads media atomically, resolves redirects, checks expiry, and exposes UploadApi', async () => {
    const dir = await makeTempDir();
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
    const { ctx } = await createRealExecutorMediaContext(async (config) => {
      const url = config.url ?? '';
      const method = (config.method ?? 'get').toUpperCase();
      if (url === 'https://short.example.test/r1' && method === 'HEAD') {
        return {
          status: 302,
          statusText: 'Found',
          headers: new AxiosHeaders({ Location: 'https://cdn.example.test/asset?dl=1' }),
          data: '',
          config,
        };
      }
      if (url === 'https://cdn.example.test/asset?dl=1' && method === 'HEAD') {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: '', config };
      }
      if (url === 'https://cdn.example.test/asset?dl=1' && method === 'GET') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders({ 'Content-Type': 'image/png' }),
          data: pngBytes,
          config,
        };
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders({ 'Content-Type': 'text/html' }),
        data: Buffer.from('<html>not media</html>'),
        config,
      };
    });

    const resolved = await resolveRedirectUrl(ctx, 'https://short.example.test/r1');
    expect(resolved).toBe('https://cdn.example.test/asset?dl=1');

    const downloaded = await downloadMediaFromUrl(ctx, resolved, {
      targetDir: dir,
      filePrefix: '../unsafe/prefix',
    });
    expect(downloaded.mimeType).toBe('image/png');
    expect(downloaded.size).toBe(pngBytes.byteLength);
    expect(downloaded.path.startsWith(dir)).toBe(true);
    const verified = await readSafeMediaFile(downloaded.path);
    expect(verified.sha256).toBe(downloaded.sha256);

    await expect(
      downloadMediaFromUrl(ctx, 'https://cdn.example.test/bad.html', { targetDir: dir }),
    ).rejects.toMatchObject({ category: 'validation' });

    const pastHex = Math.floor((Date.now() - 60_000) / 1000).toString(16);
    const futureHex = Math.floor((Date.now() + 3_600_000) / 1000).toString(16);
    expect(isMediaUrlExpired(`https://cdn.example.invalid/m.jpg?oe=${pastHex}`)).toBe(true);
    expect(isMediaUrlExpired(`https://cdn.example.invalid/m.jpg?oe=${futureHex}`)).toBe(false);

    const facade = new UploadApi(ctx);
    expect(typeof facade.uploadImage).toBe('function');
    expect(typeof facade.uploadVideo).toBe('function');
    expect(typeof facade.readSafeMediaFile).toBe('function');
  });

  it('supports optional browser photo upload with HTTP fallback on failure', async () => {
    const dir = await makeTempDir();
    const photoPath = join(dir, 'browser.jpg');
    await writeFile(photoPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x02]));

    let httpCalls = 0;
    const { ctx } = createMediaTestContext(async (config) => {
      httpCalls += 1;
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        data: 'for (;;);{"payload":{"photoID":"http-fallback-1"}}',
        config,
      };
    });

    const okPage: PageDriver = {
      evaluate: vi.fn(async () => ({
        status: 200,
        body: 'for (;;);{"payload":{"photoID":"browser-ok-1"}}',
      })) as unknown as PageDriver['evaluate'],
      cookies: async () => [],
    };
    const viaBrowser = await uploadPhoto({ ...ctx, page: okPage }, { filePath: photoPath, useBrowserUpload: true });
    expect(viaBrowser.photoId).toBe('browser-ok-1');
    expect(httpCalls).toBe(0);

    const htmlPage: PageDriver = {
      evaluate: vi.fn(async () => ({
        status: 200,
        body: '<html>blocked</html>',
      })) as unknown as PageDriver['evaluate'],
      cookies: async () => [],
    };
    const viaFallback = await uploadPhoto({ ...ctx, page: htmlPage }, { filePath: photoPath, useBrowserUpload: true });
    expect(viaFallback.photoId).toBe('http-fallback-1');
    expect(httpCalls).toBe(1);
  });

  it('retries expired/failed media downloads and attachment batches once via refresh callbacks', async () => {
    const dir = await makeTempDir();
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
    const pastHex = Math.floor((Date.now() - 120_000) / 1000).toString(16);
    const futureHex = Math.floor((Date.now() + 3_600_000) / 1000).toString(16);
    const expiredUrl = `https://cdn.example.test/old.png?oe=${pastHex}`;
    const freshUrl = `https://cdn.example.test/fresh.png?oe=${futureHex}`;
    const seenUrls: string[] = [];

    const { ctx } = createMediaTestContext(async (config) => {
      const url = config.url ?? '';
      seenUrls.push(url);
      if (url.includes('fail-once.png')) {
        return { status: 403, statusText: 'Forbidden', headers: new AxiosHeaders(), data: Buffer.from('expired'), config };
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders({ 'Content-Type': 'image/png' }),
        data: pngBytes,
        config,
      };
    });

    const refreshExpired = vi.fn(async () => freshUrl);
    const dl1 = await downloadMediaFromUrl(ctx, expiredUrl, { targetDir: dir, refreshUrl: refreshExpired });
    expect(dl1.size).toBe(pngBytes.byteLength);
    expect(refreshExpired).toHaveBeenCalledTimes(1);
    expect(seenUrls).toEqual([freshUrl]);

    const refreshOnError = vi.fn(async () => freshUrl);
    const dl2 = await downloadMediaFromUrl(ctx, 'https://cdn.example.test/fail-once.png', {
      targetDir: dir,
      refreshUrl: refreshOnError,
    });
    expect(dl2.size).toBe(pngBytes.byteLength);
    expect(refreshOnError).toHaveBeenCalledTimes(1);

    const ac = new AbortController();
    ac.abort();
    const refreshAborted = vi.fn(async () => freshUrl);
    await expect(
      downloadMediaFromUrl(ctx, 'https://cdn.example.test/fail-once.png', {
        targetDir: dir,
        signal: ac.signal,
        refreshUrl: refreshAborted,
      }),
    ).rejects.toMatchObject({ category: 'aborted' });
    expect(refreshAborted).not.toHaveBeenCalled();

    const preRefreshed = await uploadAttachmentsWithRefresh(
      [expiredUrl],
      async (urls) => urls.map((u) => `uploaded:${u}`),
      { refreshUrls: async () => [freshUrl] },
    );
    expect(preRefreshed).toEqual([`uploaded:${freshUrl}`]);

    const retriedOnEmpty = vi.fn(async () => [freshUrl]);
    const emptyThenOk = await uploadAttachmentsWithRefresh(
      ['https://cdn.example.test/a.png'],
      async (urls) => (urls[0] === freshUrl ? ['id-2'] : []),
      { refreshUrls: retriedOnEmpty },
    );
    expect(emptyThenOk).toEqual(['id-2']);
    expect(retriedOnEmpty).toHaveBeenCalledTimes(1);

    const errThenOk = await uploadAttachmentsWithRefresh(
      ['https://cdn.example.test/a.png'],
      async (urls) => {
        if (urls[0] !== freshUrl) throw new Error('expired signature');
        return ['id-3'];
      },
      { refreshUrls: async () => [freshUrl] },
    );
    expect(errThenOk).toEqual(['id-3']);

    // Proactive expired-URL refresh returning empty must NOT trigger a second refresh call on failure/empty
    const emptyDlRefresh = vi.fn(async () => '   ');
    await expect(
      downloadMediaFromUrl(ctx, `https://cdn.example.test/fail-once.png?oe=${pastHex}`, {
        targetDir: dir,
        refreshUrl: emptyDlRefresh,
      }),
    ).rejects.toMatchObject({ category: 'permission' });
    expect(emptyDlRefresh).toHaveBeenCalledTimes(1);

    const emptyBatchRefresh = vi.fn(async () => []);
    const emptyBatchRes = await uploadAttachmentsWithRefresh([expiredUrl], async () => [], {
      refreshUrls: emptyBatchRefresh,
    });
    expect(emptyBatchRes).toEqual([]);
    expect(emptyBatchRefresh).toHaveBeenCalledTimes(1);

    const emptyBatchErrRefresh = vi.fn(async () => []);
    await expect(
      uploadAttachmentsWithRefresh(
        [expiredUrl],
        async () => {
          throw new Error('still expired');
        },
        { refreshUrls: emptyBatchErrRefresh },
      ),
    ).rejects.toThrow('still expired');
    expect(emptyBatchErrRefresh).toHaveBeenCalledTimes(1);
  });
});
