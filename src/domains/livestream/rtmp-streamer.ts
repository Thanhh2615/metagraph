import { MetaGraphError } from '../../core/protocol/errors.js';
import { NOOP_LOGGER } from '../../core/transport/contracts.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import { requireNonEmpty } from '../_shared/context.js';
import type {
  FfmpegCommandLike,
  FfmpegFactory,
  LoadedRtmpPeers,
  RtmpStreamHandle,
  StartRtmpStreamInput,
} from './types.js';

const FFMPEG_PACKAGE: string = 'fluent-ffmpeg';
const FFMPEG_STATIC_PACKAGE: string = 'ffmpeg-static';
const DEFAULT_STOP_GRACE_MS = 2500;
const KILL_SETTLE_MS = 1000;

function extractModuleDefault(mod: unknown): unknown {
  return isRecord(mod) && 'default' in mod ? mod['default'] : mod;
}

function isFfmpegFactory(value: unknown): value is FfmpegFactory {
  return typeof value === 'function';
}

async function defaultLoadPeers(): Promise<LoadedRtmpPeers> {
  let rawFfmpeg: unknown;
  try {
    rawFfmpeg = await import(FFMPEG_PACKAGE);
  } catch (cause) {
    throw new MetaGraphError({
      category: 'validation',
      message: 'Optional peer dependency "fluent-ffmpeg" is required for RTMP streaming',
      retryable: false,
      cause,
    });
  }
  const candidate = extractModuleDefault(rawFfmpeg);
  if (!isFfmpegFactory(candidate)) {
    throw new MetaGraphError({
      category: 'validation',
      message: 'Loaded "fluent-ffmpeg" module does not export a factory function',
      retryable: false,
    });
  }
  try {
    const rawStatic: unknown = await import(FFMPEG_STATIC_PACKAGE);
    const staticVal = extractModuleDefault(rawStatic);
    if (typeof staticVal === 'string' && staticVal.trim().length > 0) {
      return { ffmpeg: candidate, ffmpegPath: staticVal };
    }
  } catch {
    // Optional ffmpeg-static binary may be absent when system ffmpeg is in PATH.
  }
  return { ffmpeg: candidate };
}

async function resolveFfmpegFactory(input: StartRtmpStreamInput): Promise<FfmpegFactory> {
  if (input.ffmpegFactory !== undefined) return input.ffmpegFactory;
  const loader = input.loadPeers ?? defaultLoadPeers;
  let peers: LoadedRtmpPeers;
  try {
    peers = await loader();
  } catch (cause) {
    if (cause instanceof MetaGraphError) throw cause;
    throw new MetaGraphError({
      category: 'validation',
      message: 'Failed to load optional RTMP FFmpeg peer dependencies',
      retryable: false,
      cause,
    });
  }
  if (peers.ffmpegPath !== undefined && typeof peers.ffmpeg.setFfmpegPath === 'function') {
    peers.ffmpeg.setFfmpegPath(peers.ffmpegPath);
  }
  return peers.ffmpeg;
}

function waitWithinBudget(done: Promise<void>, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), Math.max(1, ms));
    timer.unref?.();
    void done.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(true);
      },
    );
  });
}

/** Validates that a target ingest URL uses rtmp:// or rtmps://. */
export function validateRtmpTarget(rawUrl: string): string {
  const cleanUrl = requireNonEmpty(rawUrl, 'rtmpUrl');
  if (!cleanUrl.startsWith('rtmp://') && !cleanUrl.startsWith('rtmps://')) {
    throw new MetaGraphError({
      category: 'validation',
      message: 'rtmpUrl must use rtmp:// or rtmps:// scheme',
      retryable: false,
    });
  }
  return cleanUrl;
}

/** Masks path and query stream-key segments from an RTMP ingest URL before logging. */
export function redactRtmpUrl(rawUrl: string): string {
  try {
    const schemeEnd = rawUrl.indexOf('://');
    if (schemeEnd <= 0) return 'rtmp://[redacted]/***';
    const scheme = rawUrl.slice(0, schemeEnd);
    const parsed = new URL(`http${rawUrl.slice(schemeEnd)}`);
    const port = parsed.port.length > 0 ? `:${parsed.port}` : '';
    return `${scheme}://${parsed.hostname}${port}/***`;
  } catch {
    return 'rtmp://[redacted]/***';
  }
}

function scrubStreamUrl(text: string, rawRtmpUrl: string, safeUrl: string): string {
  return text.split(rawRtmpUrl).join(safeUrl).replace(/rtmps?:\/\/[^\s"']+/gi, (match) => redactRtmpUrl(match));
}

function trySendGracefulQuit(command: FfmpegCommandLike): void {
  const stdin = command.ffmpegProc?.stdin;
  if (stdin === undefined || stdin === null) return;
  if (stdin.writable === false || stdin.destroyed === true) return;
  stdin.write('q\n');
}

function bindCommandEvents(
  command: FfmpegCommandLike,
  rtmpUrl: string,
  state: { stoppedByCaller: boolean },
  logger: NonNullable<StartRtmpStreamInput['logger']>,
): Promise<void> {
  const safeUrl = redactRtmpUrl(rtmpUrl);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const settleResolve = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };

    command
      .on('start', (cmdLine) => {
        const label = typeof cmdLine === 'string' ? scrubStreamUrl(cmdLine, rtmpUrl, safeUrl) : 'ffmpeg';
        logger.debug('RTMP stream started', { rtmpUrl: safeUrl, command: label });
      })
      .on('stderr', (line) => {
        if (typeof line === 'string' && line.length > 0) {
          logger.debug('RTMP FFmpeg stderr', { line: scrubStreamUrl(line, rtmpUrl, safeUrl).slice(0, 240) });
        }
      })
      .on('end', () => {
        logger.info('RTMP stream ended', { rtmpUrl: safeUrl });
        settleResolve();
      })
      .on('error', (err) => {
        if (state.stoppedByCaller) {
          settleResolve();
          return;
        }
        if (settled) return;
        settled = true;
        const rawMsg = err instanceof Error
          ? err.message
          : (isRecord(err) ? readString(err, 'message') : undefined) ?? 'RTMP FFmpeg process error';
        const safeMsg = scrubStreamUrl(rawMsg, rtmpUrl, safeUrl);
        logger.error('RTMP stream errored', { rtmpUrl: safeUrl, message: safeMsg });
        reject(new MetaGraphError({ category: 'network', message: safeMsg, retryable: false, cause: err }));
      });
  });
}

/** Starts an RTMP FFmpeg ingest stream using injected or lazily-loaded optional peer dependencies. */
export async function startRtmpStream(input: StartRtmpStreamInput): Promise<RtmpStreamHandle> {
  const inputPath = requireNonEmpty(input.inputPath, 'inputPath');
  const rtmpUrl = validateRtmpTarget(input.rtmpUrl);
  const logger = input.logger ?? NOOP_LOGGER;
  const ffmpeg = await resolveFfmpegFactory(input);
  const state = { stoppedByCaller: false };
  let stopPromise: Promise<void> | undefined;

  const command = ffmpeg(inputPath)
    .inputOptions(['-re'])
    .outputOptions([
      '-c:v',
      'libx264',
      '-preset',
      input.preset ?? 'veryfast',
      '-b:v',
      input.videoBitrate ?? '2M',
      '-c:a',
      'aac',
      '-b:a',
      input.audioBitrate ?? '128k',
      '-f',
      'flv',
    ])
    .addOption('-loglevel', 'error')
    .output(rtmpUrl);

  const done = bindCommandEvents(command, rtmpUrl, state, logger);
  command.run();

  const stop = (graceMs = DEFAULT_STOP_GRACE_MS): Promise<void> => {
    if (stopPromise !== undefined) return stopPromise;
    state.stoppedByCaller = true;
    stopPromise = (async () => {
      try {
        trySendGracefulQuit(command);
      } catch (err) {
        logger.debug('Graceful FFmpeg stdin quit skipped', {
          reason: err instanceof Error ? err.message : 'unknown',
        });
      }
      if (await waitWithinBudget(done, graceMs)) return;
      try {
        command.kill('SIGKILL');
      } catch (err) {
        logger.warn('Failed to send SIGKILL to FFmpeg process', {
          reason: err instanceof Error ? err.message : 'unknown',
        });
      }
      await waitWithinBudget(done, KILL_SETTLE_MS);
    })();
    return stopPromise;
  };

  return {
    command,
    rtmpUrl,
    done,
    isStopped: () => state.stoppedByCaller,
    stop,
  };
}

/** Stops an active RTMP stream handle cleanly, falling back to SIGKILL after graceMs. */
export async function stopStream(handle: RtmpStreamHandle, graceMs?: number): Promise<void> {
  await handle.stop(graceMs);
}
