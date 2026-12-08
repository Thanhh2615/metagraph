import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { classifyHttpStatus, MetaGraphError } from '../../core/protocol/errors.js';
import { getExtensionForMime, getMimeType } from '../../core/utils/mime.js';
import { isRecord, toFiniteNumber } from '../../core/utils/guard.js';
import { createClientMutationId } from '../_shared/text.js';
import {
  followHttpRedirects,
  parseHttpUrl,
  requirePositiveId,
  sleepAbortable,
  toExecuteOptions,
  type DomainCallOptions,
  type DomainContext,
} from '../_shared/context.js';
import { receiveVideoUpload, startVideoUpload, transferVideoBytes } from './chunk-transfer.js';
import { DEFAULT_MAX_MEDIA_BYTES, readSafeMediaFile } from './file-guard.js';
import { requireMediaRuntime } from './photo-uploader.js';
import type {
  CopyrightPrecheckOptions,
  CopyrightPrecheckResult,
  DownloadedMedia,
  DownloadMediaOptions,
  MediaAttachment,
  ResolveRedirectOptions,
  UploadAttachmentsRefreshOptions,
  UploadedVideo,
  UploadVideoInput,
  VideoUploadEntryPoint,
  VideoUploadFrom,
  VideoUploadKind,
  VideoUploadSource,
} from './types.js';

const DEFAULT_PRECHECK_MAX_POLLS = 6;
const DEFAULT_PRECHECK_POLL_MS = 2_500;
const DEFAULT_EXPIRY_BUFFER_MS = 5 * 60 * 1_000;
const REJECTED_MEDIA_CONTENT_TYPE = /^(?:text\/|application\/(?:json|xml|xhtml\+xml|javascript))/i;
const SAFE_PREFIX_CHARS = /[^a-zA-Z0-9_-]/g;

function mapVideoUploadPreset(kind: VideoUploadKind): { readonly source: VideoUploadSource; readonly entryPoint: VideoUploadEntryPoint; readonly uploadFrom: VideoUploadFrom } {
  if (kind === 'reel') return { source: 'reel_composer', entryPoint: 'permalink', uploadFrom: 'feed' };
  if (kind === 'comment') return { source: 'comment', entryPoint: 'feed_story', uploadFrom: 'feed_story' };
  return { source: 'composer', entryPoint: 'feed', uploadFrom: 'group' };
}

function normalizeNonNegativeInt(value: number | undefined, fallback: number, min: number): number {
  return value !== undefined && Number.isFinite(value) && value >= min ? Math.floor(value) : fallback;
}

function readCopyrightNode(data: unknown, mergedData: Record<string, unknown>): Record<string, unknown> | undefined {
  if (isRecord(data) && isRecord(data['copyright_precheck_progress'])) return data;
  if (isRecord(data) && isRecord(data['video'])) return data['video'];
  return isRecord(mergedData['video']) ? mergedData['video'] : undefined;
}

function evaluateCopyrightSnapshot(node: Record<string, unknown> | undefined): CopyrightPrecheckResult | undefined {
  if (node === undefined) return undefined;
  const progress = isRecord(node['copyright_precheck_progress']) ? node['copyright_precheck_progress'] : undefined;
  const early = progress !== undefined && isRecord(progress['early_return_result']) ? progress['early_return_result'] : undefined;
  const hasEarlyViolation = Boolean(early?.['found_early_violation'] === true || early?.['early_violation_result']);
  const percentage = Math.round(toFiniteNumber(progress?.['percentage']) ?? 0);
  if (hasEarlyViolation) return { status: 'warning', percentage, hasEarlyViolation: true };
  if (percentage >= 100 || node['if_copyright_precheck_is_finished'] === true) {
    return { status: 'clear', percentage: Math.min(100, percentage), hasEarlyViolation: false };
  }
  return { status: 'pending', percentage, hasEarlyViolation: false };
}

async function pollCopyrightSnapshot(ctx: DomainContext, videoId: string, callOpts?: DomainCallOptions, signal?: AbortSignal): Promise<CopyrightPrecheckResult | undefined> {
  if (signal?.aborted) throw new MetaGraphError({ category: 'aborted', message: 'Copyright precheck aborted' });
  const execOpts = toExecuteOptions(callOpts, ...(signal !== undefined ? [{ signal }] : []));
  const res = await ctx.executor.execute('posts.videoCopyrightPrecheck', { videoID: videoId }, execOpts);
  return evaluateCopyrightSnapshot(readCopyrightNode(res.data, res.raw.mergedData));
}

/** Polls video copyright precheck status with configurable `pollIntervalMs` and `maxPolls`. */
export async function checkCopyrightPrecheck(
  ctx: DomainContext,
  videoId: string,
  options?: CopyrightPrecheckOptions,
  callOpts?: DomainCallOptions,
): Promise<CopyrightPrecheckResult> {
  const cleanVideoId = requirePositiveId(videoId, 'videoId');
  const maxPolls = normalizeNonNegativeInt(options?.maxPolls, DEFAULT_PRECHECK_MAX_POLLS, 1);
  const pollIntervalMs = normalizeNonNegativeInt(options?.pollIntervalMs, DEFAULT_PRECHECK_POLL_MS, 0);
  const signal = options?.signal ?? callOpts?.signal;
  let lastPercentage = 0;

  for (let attempt = 1; attempt <= maxPolls; attempt += 1) {
    const snapshot = await pollCopyrightSnapshot(ctx, cleanVideoId, callOpts, signal);
    if (snapshot !== undefined && snapshot.status !== 'pending') return snapshot;
    if (snapshot !== undefined) lastPercentage = snapshot.percentage;
    if (attempt < maxPolls && pollIntervalMs > 0) await sleepAbortable(pollIntervalMs, signal);
  }
  return { status: 'pending', percentage: lastPercentage, hasEarlyViolation: false };
}

async function publishCommentVideoAttachment(
  ctx: DomainContext,
  videoId: string,
  targetId: string,
  waterfallId: string,
  callOpts?: DomainCallOptions,
  signal?: AbortSignal,
): Promise<void> {
  await ctx.executor.execute(
    'posts.publishCommentVideo',
    {
      input: {
        basic_data: {
          source: 'COMPOSER', target_id: targetId, video_id: videoId, waterfall_id: waterfallId.replace(/-/g, ''),
          creator_product: '2', composer_entry_point_ref: 'feed_story', composer_dialog_version: null,
          has_file_been_replaced: false, supports_chunking: true,
        },
        actor_id: targetId,
        client_mutation_id: createClientMutationId(),
      },
    },
    toExecuteOptions(callOpts, ...(signal !== undefined ? [{ signal }] : [])),
  );
}

/** Uploads a local video using the unified 3-step resumable pipeline and optional copyright precheck. */
export async function uploadVideo(ctx: DomainContext, input: UploadVideoInput, callOpts?: DomainCallOptions): Promise<UploadedVideo> {
  const kind: VideoUploadKind = input.kind ?? 'post';
  const preset = mapVideoUploadPreset(kind);
  const file = await readSafeMediaFile(input.filePath, {
    allowedMimePrefixes: ['video/'], ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
  });
  const session = await startVideoUpload(ctx, {
    size: file.size, extension: file.extension || 'mp4', source: preset.source, entryPoint: preset.entryPoint,
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  }, callOpts);
  const receipt = await transferVideoBytes(ctx, session, file.bytes, {
    fileName: file.fileName, mimeType: file.mimeType, uploadFrom: preset.uploadFrom,
    ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
    ...(input.handshakeDelayMs !== undefined ? { handshakeDelayMs: input.handshakeDelayMs } : {}),
    ...(input.retryDelayMs !== undefined ? { retryDelayMs: input.retryDelayMs } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.onProgress !== undefined ? { onProgress: input.onProgress } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  }, callOpts);
  const videoId = await receiveVideoUpload(ctx, session, receipt.handle, {
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (kind === 'comment' && input.publishCommentAttachment !== false) {
    await publishCommentVideoAttachment(ctx, videoId, session.targetId, session.waterfallId, callOpts, input.signal);
  }
  const copyright = input.precheck !== undefined && input.precheck !== false && kind !== 'comment'
    ? await checkCopyrightPrecheck(ctx, videoId, input.precheck, callOpts)
    : undefined;
  return { videoId, kind, mimeType: file.mimeType, size: file.size, sha256: file.sha256, ...(copyright !== undefined ? { copyright } : {}) };
}

function toBufferBody(body: unknown): Buffer {
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  throw new MetaGraphError({ category: 'parse', message: 'Expected binary arraybuffer response body' });
}

function resolveDownloadExtension(parsedUrl: URL, contentType: string): string {
  const urlExt = extname(parsedUrl.pathname).replace(/^\./, '').toLowerCase();
  if (urlExt.length > 0 && getMimeType(`f.${urlExt}`) !== 'application/octet-stream') return urlExt;
  return getExtensionForMime(contentType) ?? (urlExt.length > 0 ? urlExt : 'bin');
}

async function writeAtomicDownload(targetDir: string, fileName: string, buffer: Buffer): Promise<string> {
  await mkdir(targetDir, { recursive: true });
  const finalPath = join(targetDir, fileName);
  const tmpPath = `${finalPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, buffer);
    await rename(tmpPath, finalPath);
    return finalPath;
  } catch (error: unknown) {
    await unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}

async function downloadMediaOnce(
  ctx: DomainContext,
  url: string,
  options: DownloadMediaOptions,
): Promise<DownloadedMedia> {
  const parsedUrl = parseHttpUrl(url, 'url');
  const runtime = requireMediaRuntime(ctx);
  const maxBytes = normalizeNonNegativeInt(options.maxBytes, DEFAULT_MAX_MEDIA_BYTES, 1);
  const res = await runtime.http.requestRaw({
    method: 'GET',
    url: parsedUrl.href,
    responseType: 'arraybuffer',
    retryTransient: true,
    headers: {
      'User-Agent': runtime.profile.headers.userAgent,
      Accept: 'image/avif,image/webp,image/apng,image/*,video/*,*/*;q=0.8',
    },
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (res.status >= 400) throw classifyHttpStatus(res.status, '', res.finalUrl);
  const rawCt = String(res.headers?.['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (rawCt.length > 0 && REJECTED_MEDIA_CONTENT_TYPE.test(rawCt)) {
    throw new MetaGraphError({ category: 'validation', message: `Unexpected non-media content-type '${rawCt}'` });
  }
  const buffer = toBufferBody(res.body);
  if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) {
    throw new MetaGraphError({ category: 'validation', message: `Downloaded media size (${buffer.byteLength}) violates bounds` });
  }
  const safePrefix = (options.filePrefix ?? '').replace(SAFE_PREFIX_CHARS, '').slice(0, 32);
  const fileName = `${safePrefix.length > 0 ? `${safePrefix}-` : ''}${randomUUID()}.${resolveDownloadExtension(parsedUrl, rawCt)}`;
  const finalPath = await writeAtomicDownload(options.targetDir, fileName, buffer);
  return {
    path: finalPath,
    mimeType: rawCt.length > 0 ? rawCt : getMimeType(finalPath),
    size: buffer.byteLength,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    finalUrl: res.finalUrl ?? parsedUrl.href,
  };
}

/** Downloads media bytes safely with MIME checks, atomic persistence, and optional retry-once URL refresh. */
export async function downloadMediaFromUrl(
  ctx: DomainContext,
  url: string,
  options: DownloadMediaOptions,
): Promise<DownloadedMedia> {
  let refreshedOnce = false;
  if (options.refreshUrl !== undefined && isMediaUrlExpired(url)) {
    refreshedOnce = true;
    const refreshed = (await options.refreshUrl())?.trim();
    if (refreshed !== undefined && refreshed.length > 0) {
      return downloadMediaOnce(ctx, refreshed, options);
    }
  }
  try {
    return await downloadMediaOnce(ctx, url, options);
  } catch (error: unknown) {
    if (
      refreshedOnce ||
      options.refreshUrl === undefined ||
      (error instanceof MetaGraphError && error.category === 'aborted')
    ) {
      throw error;
    }
    const refreshed = (await options.refreshUrl())?.trim();
    if (refreshed === undefined || refreshed.length === 0 || refreshed === url.trim()) {
      throw error;
    }
    return downloadMediaOnce(ctx, refreshed, options);
  }
}

/**
 * Runs an attachment upload attempt and, when all inputs are expired or the initial attempt
 * returns an empty result, refreshes candidate URLs once via `refreshUrls` and retries.
 */
export async function uploadAttachmentsWithRefresh<T>(
  urls: readonly string[],
  uploadAttempt: (candidateUrls: readonly string[]) => Promise<T>,
  options?: UploadAttachmentsRefreshOptions<T>,
): Promise<T> {
  const cleanUrls = urls.map((u) => u.trim()).filter((u) => u.length > 0);
  const refresh = options?.refreshUrls;
  const nowMs = options?.nowMs ?? Date.now();
  const bufferMs = options?.expiryBufferMs ?? DEFAULT_EXPIRY_BUFFER_MS;
  const isEmpty = options?.isEmpty ?? ((value: T) => Array.isArray(value) && value.length === 0);

  let refreshedOnce = false;
  const allExpired = cleanUrls.length > 0 && cleanUrls.every((u) => isMediaUrlExpired(u, nowMs, bufferMs));
  if (refresh !== undefined && allExpired) {
    refreshedOnce = true;
    const fresh = (await refresh()).map((u) => u.trim()).filter((u) => u.length > 0);
    if (fresh.length > 0) return uploadAttempt(fresh);
  }

  let initialResult: T;
  let initialError: unknown;
  try {
    initialResult = await uploadAttempt(cleanUrls);
    if (!isEmpty(initialResult) || refresh === undefined || refreshedOnce) return initialResult;
  } catch (error: unknown) {
    if (
      refreshedOnce ||
      refresh === undefined ||
      (error instanceof MetaGraphError && error.category === 'aborted')
    ) {
      throw error;
    }
    initialError = error;
    initialResult = undefined as T;
  }

  const fresh = (await refresh()).map((u) => u.trim()).filter((u) => u.length > 0);
  if (fresh.length === 0) {
    if (initialError !== undefined) throw initialError;
    return initialResult;
  }
  return uploadAttempt(fresh);
}

/** Resolves redirect chains safely using `HEAD` with transient retries, falling back once to `GET`. */
export function resolveRedirectUrl(
  ctx: DomainContext,
  url: string,
  options?: ResolveRedirectOptions,
): Promise<string> {
  return followHttpRedirects(ctx, url, { ...options, fallbackToGet: true });
}

/** Checks whether a signed media URL carrying an `oe` hex epoch parameter is expired or nearing expiry. */
export function isMediaUrlExpired(rawUrl: string, nowMs: number = Date.now(), bufferMs: number = DEFAULT_EXPIRY_BUFFER_MS): boolean {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (trimmed.length === 0) return false;
  try {
    const oeHex = new URL(trimmed).searchParams.get('oe')?.trim();
    if (oeHex === undefined || !/^[0-9a-f]+$/i.test(oeHex)) return false;
    const oeSeconds = Number.parseInt(oeHex, 16);
    return Number.isFinite(oeSeconds) && oeSeconds > 0 && oeSeconds * 1000 <= nowMs + bufferMs;
  } catch {
    return false;
  }
}

/** Converts uploaded videos into GraphQL composer attachment payloads. */
export function toVideoAttachments(videos: readonly UploadedVideo[]): MediaAttachment[] {
  return videos.map((video) => ({ video: { id: video.videoId, notify_when_processed: true } }));
}

/** Converts uploaded business videos into Business Composer attachment payloads. */
export function toBusinessVideoAttachments(videos: readonly UploadedVideo[], options?: { readonly thumbnailFileId?: string; readonly title?: string }): MediaAttachment[] {
  return videos.map((video) => ({
    video: {
      id: video.videoId, should_skip_encoding: false, estimated_video_length_in_ms: 0,
      ...(options?.title !== undefined ? { title: options.title } : {}),
      additional_video_metadata: {
        ...(options?.thumbnailFileId !== undefined ? { thumbnailFileID: options.thumbnailFileId } : {}),
        autoGenCaptionsSettings: { autogenerate_captions_enabled: false, should_review_all_captions: false },
        embeddable: true,
      },
    },
  }));
}
