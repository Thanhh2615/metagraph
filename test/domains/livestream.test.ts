import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../src/core/protocol/wire-profile.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import type { GraphRequest, Logger, TransportAdapter } from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import type { HttpTransport } from '../../src/core/transport/http-transport.js';
import type { DomainContext } from '../../src/domains/_shared/context.js';
import { LivestreamApi } from '../../src/api/business-ops.api.js';
import {
  attachFeaturedLink,
  createBroadcast,
  editBroadcastMetadata,
  editBroadcastTitle,
  endBroadcast,
  getBroadcastStatus,
  readyBroadcast,
  sendViewHeartbeat,
  startBroadcastSession,
  startRtmpStream,
  stopStream,
} from '../../src/domains/livestream/index.js';
import type { FfmpegCommandLike, FfmpegFactory } from '../../src/domains/livestream/types.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import type { FlagPresetMap, OperationSpec } from '../../src/registry/types.js';
import {
  validateManifestDocument,
  validatePresetDocument,
  validateRegistryBundle,
} from '../../src/registry/validator.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const USER_COOKIE = DEFAULT_WIRE_PROFILE.cookies.userId;

interface MockFfmpegController {
  readonly factory: FfmpegFactory;
  readonly command: FfmpegCommandLike & EventEmitter;
  readonly capturedInputOptions: string[];
  readonly capturedOutputOptions: string[];
  readonly capturedAddedOptions: Array<readonly [string, string | undefined]>;
  readonly stdinWrites: string[];
  readonly killSignals: Array<string | undefined>;
  readonly setPathCalls: string[];
  outputTarget: string | undefined;
  runCalled: boolean;
}

function createMockFfmpeg(options?: {
  readonly autoEndOnQuit?: boolean;
  readonly autoEndOnKill?: boolean;
  readonly stdinWritable?: boolean;
}): MockFfmpegController {
  const emitter = new EventEmitter();
  const capturedInputOptions: string[] = [];
  const capturedOutputOptions: string[] = [];
  const capturedAddedOptions: Array<readonly [string, string | undefined]> = [];
  const stdinWrites: string[] = [];
  const killSignals: Array<string | undefined> = [];
  const setPathCalls: string[] = [];

  const controller: MockFfmpegController = {
    capturedInputOptions,
    capturedOutputOptions,
    capturedAddedOptions,
    stdinWrites,
    killSignals,
    setPathCalls,
    outputTarget: undefined,
    runCalled: false,
    command: Object.assign(emitter, {
      ffmpegProc: {
        stdin: {
          writable: options?.stdinWritable ?? true,
          destroyed: false,
          write(chunk: string): boolean {
            stdinWrites.push(chunk);
            if (chunk === 'q\n' && options?.autoEndOnQuit !== false) {
              queueMicrotask(() => emitter.emit('end'));
            }
            return true;
          },
        },
      },
      inputOptions(opts: string[]): FfmpegCommandLike {
        capturedInputOptions.push(...opts);
        return controller.command;
      },
      outputOptions(opts: string[]): FfmpegCommandLike {
        capturedOutputOptions.push(...opts);
        return controller.command;
      },
      addOption(opt: string, val?: string): FfmpegCommandLike {
        capturedAddedOptions.push([opt, val]);
        return controller.command;
      },
      output(target: string): FfmpegCommandLike {
        controller.outputTarget = target;
        return controller.command;
      },
      on(event: string, listener: (...args: unknown[]) => void): FfmpegCommandLike {
        EventEmitter.prototype.on.call(emitter, event, listener);
        return controller.command;
      },
      run(): void {
        controller.runCalled = true;
        queueMicrotask(() => emitter.emit('start', 'ffmpeg -re -i sample.mp4'));
      },
      kill(signal?: string): void {
        killSignals.push(signal);
        if (options?.autoEndOnKill !== false) {
          queueMicrotask(() => emitter.emit('end'));
        }
      },
    }),
    factory: Object.assign(
      vi.fn((_inputPath: string) => controller.command),
      {
        setFfmpegPath: vi.fn((bin: string) => {
          setPathCalls.push(bin);
        }),
      },
    ),
  };

  return controller;
}

describe('domains/livestream/rtmp-streamer', () => {
  it('configures RTMP FFmpeg pipeline, sets static path via loadPeers, and stops gracefully via stdin quit', async () => {
    const mock = createMockFfmpeg({ autoEndOnQuit: true });
    const handle = await startRtmpStream({
      inputPath: '/tmp/clip.mp4',
      rtmpUrl: 'rtmps://ingest.example.invalid:443/rtmp/stream_key_1',
      loadPeers: async () => ({ ffmpeg: mock.factory, ffmpegPath: '/usr/bin/ffmpeg-custom' }),
    });

    expect(mock.runCalled).toBe(true);
    expect(mock.setPathCalls).toEqual(['/usr/bin/ffmpeg-custom']);
    expect(mock.capturedInputOptions).toEqual(['-re']);
    expect(mock.capturedOutputOptions).toEqual([
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-b:v',
      '2M',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-f',
      'flv',
    ]);
    expect(mock.capturedAddedOptions).toContainEqual(['-loglevel', 'error']);
    expect(mock.outputTarget).toBe('rtmps://ingest.example.invalid:443/rtmp/stream_key_1');

    await Promise.all([stopStream(handle), stopStream(handle)]);
    expect(mock.stdinWrites).toEqual(['q\n']);
    expect(mock.killSignals).toEqual([]);
    expect(handle.isStopped()).toBe(true);
    await expect(handle.done).resolves.toBeUndefined();
  });

  it('falls back to SIGKILL when graceful stdin quit misses grace deadline and validates inputs/peers', async () => {
    await expect(
      startRtmpStream({
        inputPath: '/tmp/clip.mp4',
        rtmpUrl: 'https://not-rtmp.example.invalid/live',
        ffmpegFactory: createMockFfmpeg().factory,
      }),
    ).rejects.toMatchObject({ category: 'validation' });

    await expect(
      startRtmpStream({
        inputPath: '/tmp/clip.mp4',
        rtmpUrl: 'rtmp://ingest.example.invalid/live/key2',
        loadPeers: async () => {
          throw new Error('Cannot find module fluent-ffmpeg');
        },
      }),
    ).rejects.toBeInstanceOf(MetaGraphError);

    const stalled = createMockFfmpeg({ autoEndOnQuit: false, autoEndOnKill: true });
    const handle = await startRtmpStream({
      inputPath: '/tmp/clip.mp4',
      rtmpUrl: 'rtmp://ingest.example.invalid/live/key3',
      ffmpegFactory: stalled.factory,
    });

    await stopStream(handle, 15);
    expect(stalled.stdinWrites).toEqual(['q\n']);
    expect(stalled.killSignals).toEqual(['SIGKILL']);
    expect(handle.isStopped()).toBe(true);
  });

  it('redacts RTMP stream keys from all logger events while passing raw URL to FFmpeg output', async () => {
    const loggedEntries: string[] = [];
    const logger: Logger = {
      debug: (msg, meta) => loggedEntries.push(JSON.stringify({ msg, meta })),
      info: (msg, meta) => loggedEntries.push(JSON.stringify({ msg, meta })),
      warn: (msg, meta) => loggedEntries.push(JSON.stringify({ msg, meta })),
      error: (msg, meta) => loggedEntries.push(JSON.stringify({ msg, meta })),
    };
    const secretUrl = 'rtmps://ingest.example.invalid:443/rtmp/SECRET_STREAM_KEY_999?token=xyz';
    const mock = createMockFfmpeg({ autoEndOnQuit: false });
    const handle = await startRtmpStream({
      inputPath: '/tmp/clip.mp4',
      rtmpUrl: secretUrl,
      logger,
      ffmpegFactory: mock.factory,
    });

    expect(mock.outputTarget).toBe(secretUrl);
    mock.command.emit('start', `ffmpeg -re -i /tmp/clip.mp4 ${secretUrl}`);
    mock.command.emit('stderr', `Failed connecting to ${secretUrl}`);
    mock.command.emit('error', new Error(`Connection dropped for ${secretUrl}`));
    await expect(handle.done).rejects.toMatchObject({ category: 'network' });

    expect(loggedEntries.length).toBeGreaterThanOrEqual(3);
    for (const entry of loggedEntries) {
      expect(entry).not.toContain('SECRET_STREAM_KEY_999');
      expect(entry).not.toContain('token=xyz');
      expect(entry).toContain('rtmps://ingest.example.invalid:443/***');
    }
  });
});

async function createLivestreamContext(
  send: TransportAdapter['send'],
  rawRequest?: HttpTransport['requestRaw'],
): Promise<{ readonly ctx: DomainContext; readonly requests: GraphRequest[] }> {
  const presetsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
  );
  const presets: FlagPresetMap = validatePresetDocument(presetsRaw);
  const manifestRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/web/livestream.json'), 'utf8'),
  );
  const manifest = validateManifestDocument(manifestRaw, new Set(Object.keys(presets)));
  const operations: Record<string, OperationSpec> = { ...manifest.operations };
  const registry = await OperationRegistry.create({ bundled: { presets, operations } });
  const session = new SessionStore({
    cookies: `${USER_COOKIE}=10001; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`,
    fetcher: async () => ({ tokens: { csrfToken: 'CSRF_TOK', lsdToken: 'LSD_TOK' } }),
  });
  const requests: GraphRequest[] = [];
  const httpTransportAdapter: TransportAdapter = {
    name: 'http',
    send: vi.fn(async (req, ctx, signal) => {
      requests.push(req);
      return send(req, ctx, signal);
    }),
  };
  const executor = new GraphExecutor({ registry, session, httpTransport: httpTransportAdapter });
  const http = rawRequest !== undefined
    ? ({ requestRaw: rawRequest } as unknown as HttpTransport)
    : undefined;
  return {
    ctx: {
      executor,
      session,
      profile: DEFAULT_WIRE_PROFILE,
      ...(http !== undefined ? { http } : {}),
    },
    requests,
  };
}

describe('domains/livestream/broadcast', () => {
  it('creates broadcasts for personal/group audiences, readies, edits metadata/title, attaches featured links, and ends broadcast', async () => {
    let statusChecks = 0;
    const { ctx, requests } = await createLivestreamContext(async (req) => {
      if (req.operationKey === 'livestream.create') {
        return {
          status: 200,
          body: {
            data: {
              video_create: {
                video: {
                  id: '99887766',
                  input_streams: { nodes: [{ rtmp_ingest_url: 'rtmps://live.example.invalid/rtmp/key_99' }] },
                },
              },
            },
          },
        };
      }
      if (req.operationKey === 'livestream.ready') {
        return { status: 200, body: { data: { video_broadcast_ready: { broadcast_status: 'PREVIEW' } } } };
      }
      if (req.operationKey === 'livestream.status') {
        statusChecks += 1;
        return {
          status: 200,
          body: {
            data: {
              node: {
                id: '99887766',
                broadcast_status: statusChecks === 1 ? 'PRE_LIVE' : 'LIVE',
              },
            },
          },
        };
      }
      if (req.operationKey === 'livestream.scrapeFeatureLink') {
        return { status: 200, body: { data: { link_scrape: { title: 'Featured Store Page' } } } };
      }
      if (req.operationKey === 'livestream.createPromoteLinkAlert') {
        return { status: 200, body: { data: { promote_link_alert_create: { ok: true } } } };
      }
      if (req.operationKey === 'livestream.end') {
        return { status: 200, body: { data: { video_broadcast_end: { broadcast_status: 'LIVE_STOPPED' } } } };
      }
      return { status: 200, body: { data: { ok: true } } };
    });

    const created = await createBroadcast(ctx, {
      title: 'Weekly Showcase',
      description: 'Live product Q&A',
      targetId: '555000111',
    });
    expect(created.videoId).toBe('99887766');
    expect(created.rtmpIngestUrl).toBe('rtmps://live.example.invalid/rtmp/key_99');
    const createVars = requests[0]?.variables['input'] as Record<string, unknown>;
    expect(createVars['audience']).toEqual({ to_id: '555000111' });

    const ready = await readyBroadcast(ctx, { videoId: '99887766', pollIntervalMs: 1 });
    expect(ready.broadcastStatus).toBe('PRE_LIVE');

    const status = await getBroadcastStatus(ctx, '99887766');
    expect(status.isLive).toBe(true);

    await editBroadcastTitle(ctx, { videoId: '99887766', title: 'Updated Title' });
    await editBroadcastMetadata(ctx, { videoId: '99887766', description: 'Updated Desc' });

    await expect(attachFeaturedLink(ctx, { videoId: '99887766', url: 'javascript:alert(1)' })).rejects.toMatchObject({
      category: 'validation',
    });
    const linkRes = await attachFeaturedLink(ctx, {
      videoId: '99887766',
      url: 'https://shop.example.invalid/deal',
    });
    expect(linkRes.title).toBe('Featured Store Page');

    const ended = await endBroadcast(ctx, { videoId: '99887766' });
    expect(ended.isStopped).toBe(true);
  });

  it('dispatches view heartbeats through WireProfile liveViewHeartbeat endpoint and parses token bootstrap', async () => {
    const noHttp = await createLivestreamContext(async () => ({ status: 200, body: {} }));
    await expect(sendViewHeartbeat(noHttp.ctx, { videoId: '99887766' })).rejects.toMatchObject({
      category: 'validation',
    });

    const rawCalls: Array<{ url: string; body: unknown }> = [];
    const mockRaw: HttpTransport['requestRaw'] = vi.fn(async (opts) => {
      rawCalls.push({ url: opts.url, body: opts.body });
      return {
        status: 200,
        body: 'for (;;);{"__ar":1,"payload":{"tk":"hb_tok_next"}}',
      };
    });
    const { ctx } = await createLivestreamContext(async () => ({ status: 200, body: {} }), mockRaw);

    const boot = await sendViewHeartbeat(ctx, { videoId: '99887766' });
    expect(boot.ok).toBe(true);
    expect(boot.token).toBe('hb_tok_next');
    expect(rawCalls[0]?.url).toBe(
      `${DEFAULT_WIRE_PROFILE.origins.web}${DEFAULT_WIRE_PROFILE.paths.liveViewHeartbeat}`,
    );
    const bootParams = new URLSearchParams(String(rawCalls[0]?.body));
    const bootD = JSON.parse(bootParams.get('d') ?? '{}') as Record<string, unknown>;
    expect(bootD['pps']).toBeNull();
    expect(bootD['vi']).toBe('99887766');

    const beat = await sendViewHeartbeat(ctx, {
      videoId: '99887766',
      ...(boot.token !== undefined ? { token: boot.token } : {}),
      watchDurationMs: 5000,
      randomSample: 0.42,
    });
    expect(beat.ok).toBe(true);
    const beatParams = new URLSearchParams(String(rawCalls[1]?.body));
    const beatD = JSON.parse(beatParams.get('d') ?? '{}') as Record<string, unknown>;
    expect(beatD['tk']).toBe('hb_tok_next');
    expect(beatD['pps']).toMatchObject({ l: 5, r: 0.42 });
  });

  it('orchestrates startBroadcastSession with auto-end duration and guarantees stream stop on failure', async () => {
    const mock = createMockFfmpeg({ autoEndOnQuit: true });
    let endedByTimeout = false;
    const { ctx, requests } = await createLivestreamContext(async (req) => {
      if (req.operationKey === 'livestream.ready') {
        return { status: 200, body: { data: { video_broadcast_ready: { broadcast_status: 'PRE_LIVE' } } } };
      }
      if (req.operationKey === 'livestream.status') {
        return {
          status: 200,
          body: { data: { node: { broadcast_status: endedByTimeout ? 'LIVE_STOPPED' : 'LIVE' } } },
        };
      }
      if (req.operationKey === 'livestream.end') {
        endedByTimeout = true;
        return { status: 200, body: { data: { video_broadcast_end: { broadcast_status: 'LIVE_STOPPED' } } } };
      }
      return { status: 200, body: { data: { ok: true } } };
    });

    const sessionRes = await startBroadcastSession(ctx, {
      videoId: '99887766',
      rtmpUrl: 'rtmps://live.example.invalid/rtmp/key_99',
      inputPath: '/tmp/clip.mp4',
      title: 'Session Title',
      durationSeconds: 0.02,
      readyPollIntervalMs: 1,
      liveStartPollIntervalMs: 1,
      monitorIntervalMs: 5,
      maxMonitorPolls: 50,
      ffmpegFactory: mock.factory,
    });
    expect(sessionRes.startedLive).toBe(true);
    expect(sessionRes.autoEnded).toBe(true);
    expect(sessionRes.finalStatus).toBe('LIVE_STOPPED');
    expect(mock.stdinWrites).toEqual(['q\n']);
    expect(requests.some((r) => r.operationKey === 'livestream.end')).toBe(true);

    const errMock = createMockFfmpeg({ autoEndOnQuit: true });
    const failing = await createLivestreamContext(async (req) => {
      if (req.operationKey === 'livestream.ready') {
        return { status: 200, body: { data: { video_broadcast_ready: { broadcast_status: 'PRE_LIVE' } } } };
      }
      return { status: 500, body: { error: 'boom' } };
    });
    await expect(
      startBroadcastSession(failing.ctx, {
        videoId: '99887766',
        rtmpUrl: 'rtmps://live.example.invalid/rtmp/key_fail',
        inputPath: '/tmp/clip.mp4',
        readyPollIntervalMs: 1,
        liveStartPollIntervalMs: 1,
        ffmpegFactory: errMock.factory,
      }),
    ).rejects.toThrow();
    expect(errMock.stdinWrites).toEqual(['q\n']);

    const api = new LivestreamApi(ctx);
    expect(typeof api.createLivestream).toBe('function');
    expect(typeof api.readyLivestream).toBe('function');
    expect(typeof api.checkLiveStatus).toBe('function');
    expect(typeof api.editTitle).toBe('function');
    expect(typeof api.editMetadata).toBe('function');
    expect(typeof api.attachFeaturedLink).toBe('function');
    expect(typeof api.endLivestream).toBe('function');
    expect(typeof api.increaseLiveViews).toBe('function');
    expect(typeof api.startRtmpStream).toBe('function');
    expect(typeof api.stopRtmpStream).toBe('function');
    expect(typeof api.startLivestream).toBe('function');

    const presetsRaw: unknown = JSON.parse(
      await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
    );
    const manifestRaw: unknown = JSON.parse(
      await readFile(join(PACKAGE_ROOT, 'registry/web/livestream.json'), 'utf8'),
    );
    const presets = validatePresetDocument(presetsRaw);
    const manifest = validateManifestDocument(manifestRaw, new Set(Object.keys(presets)));
    expect(validateRegistryBundle({ presets, operations: manifest.operations })).toEqual([]);
  });

  it('validates rtmpUrl upfront before readyBroadcast and aborts cleanly if FFmpeg errors mid-session', async () => {
    const preflight = await createLivestreamContext(async () => ({ status: 200, body: {} }));
    await expect(
      startBroadcastSession(preflight.ctx, {
        videoId: '99887766',
        rtmpUrl: 'https://invalid.example.invalid/live',
        inputPath: '/tmp/clip.mp4',
      }),
    ).rejects.toMatchObject({ category: 'validation' });
    expect(preflight.requests).toEqual([]);

    const crashMock = createMockFfmpeg({ autoEndOnQuit: true });
    let statusPolls = 0;
    const crashing = await createLivestreamContext(async (req) => {
      if (req.operationKey === 'livestream.ready') {
        return { status: 200, body: { data: { video_broadcast_ready: { broadcast_status: 'PRE_LIVE' } } } };
      }
      if (req.operationKey === 'livestream.status') {
        statusPolls += 1;
        if (statusPolls === 2) {
          setTimeout(() => crashMock.command.emit('error', new Error('broken pipe')), 5);
        }
        return { status: 200, body: { data: { node: { broadcast_status: 'LIVE' } } } };
      }
      return { status: 200, body: { data: { ok: true } } };
    });

    await expect(
      startBroadcastSession(crashing.ctx, {
        videoId: '99887766',
        rtmpUrl: 'rtmps://live.example.invalid/rtmp/crash_key',
        inputPath: '/tmp/clip.mp4',
        readyPollIntervalMs: 1,
        liveStartPollIntervalMs: 1,
        monitorIntervalMs: 50,
        maxMonitorPolls: 3,
        ffmpegFactory: crashMock.factory,
      }),
    ).rejects.toMatchObject({ category: 'network', message: 'broken pipe' });
    expect(statusPolls).toBe(2);
  });
});
