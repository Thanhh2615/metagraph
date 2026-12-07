import { randomUUID } from 'node:crypto';
import FormData from 'form-data';
import { classifyHttpStatus, MetaGraphError } from '../../core/protocol/errors.js';
import { parseWireResponse, type RawWireResponse } from '../../core/protocol/response-parser.js';
import type { WireProfile } from '../../core/protocol/wire-profile.js';
import type { SessionContext } from '../../core/session/session-store.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import { requireNonEmpty, sleepAbortable, toExecuteOptions, type DomainCallOptions, type DomainContext } from '../_shared/context.js';
import { buildMediaQueryParams, ensureMediaSession, requireMediaRuntime, type MediaRuntimeDeps } from './photo-uploader.js';
import type {
  VideoReceiveOptions,
  VideoTransferOptions,
  VideoTransferReceipt,
  VideoUploadEntryPoint,
  VideoUploadFrom,
  VideoUploadSession,
  VideoUploadSource,
  VideoUploadStartOptions,
} from './types.js';

const DEFAULT_TRANSFER_ATTEMPTS = 2;
const DEFAULT_HANDSHAKE_DELAY_MS = 250;
const DEFAULT_RETRY_DELAY_MS = 1_000;
const MIN_UPLOAD_TIMEOUT_MS = 300_000;
const MAX_UPLOAD_TIMEOUT_MS = 1_800_000;
const SAFE_HOST_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const RECEIPT_HANDLE_PATTERN = /"h"\s*:\s*"([^"]+)"/;

function normalizePositiveCount(value: number | undefined, fallback: number, min: number): number {
  return value !== undefined && Number.isFinite(value) && value >= min ? Math.floor(value) : fallback;
}

function buildStartForm(
  sessionCtx: SessionContext,
  profile: WireProfile,
  size: number,
  waterfallId: string,
  sessionId: string,
  targetId: string,
  source: VideoUploadSource,
  entryPoint: VideoUploadEntryPoint,
  extension: string,
): FormData {
  const form = new FormData();
  const baseFields: Readonly<Record<string, string>> = {
    file_size: String(size), file_extension: extension, target_id: targetId, source,
    composer_dialog_version: '', waterfall_id: waterfallId, composer_session_id: sessionId,
    composer_entry_point_ref: entryPoint, composer_work_shared_draft_mode: '',
    has_file_been_replaced: 'false', supports_chunking: 'true', supports_file_api: 'true',
    partition_start_offset: '0', partition_end_offset: String(size), creator_product: '2',
    spherical: 'false', video_publisher_action_source: '',
  };
  for (const [key, value] of Object.entries(baseFields)) form.append(key, value);
  for (const [key, value] of buildMediaQueryParams(sessionCtx, profile).entries()) form.append(key, value);
  return form;
}

function extractVideoId(raw: RawWireResponse, profile: WireProfile): string | undefined {
  const parsed = parseWireResponse(raw, { profile });
  const root = parsed.frames[0];
  if (!isRecord(root)) return undefined;
  const payload = isRecord(root['payload']) ? root['payload'] : root;
  const strId = readString(payload, 'video_id')?.trim();
  if (strId !== undefined && strId.length > 0) return strId;
  const numId = payload['video_id'];
  return typeof numId === 'number' && Number.isFinite(numId) ? String(numId) : undefined;
}

/** Step 1: Initializes a resumable video upload session and returns session metadata. */
export async function startVideoUpload(ctx: DomainContext, options: VideoUploadStartOptions, callOpts?: DomainCallOptions): Promise<VideoUploadSession> {
  if (!Number.isFinite(options.size) || options.size <= 0) {
    throw new MetaGraphError({ category: 'validation', message: 'Video size must be a positive finite number' });
  }
  const extension = requireNonEmpty(options.extension, 'extension').replace(/^\./, '').toLowerCase();
  const runtime = requireMediaRuntime(ctx);
  const sessionCtx = await ensureMediaSession(runtime, callOpts, options.signal);
  const source: VideoUploadSource = options.source ?? 'composer';
  const entryPoint: VideoUploadEntryPoint = options.entryPoint ?? 'feed';
  const targetId = options.targetId?.trim() || sessionCtx.activeActorId;
  const waterfallId = randomUUID();
  const sessionId = randomUUID();
  const startQuery = new URLSearchParams([
    [runtime.profile.formKeys.actorId, sessionCtx.activeActorId], [runtime.profile.formKeys.asyncFlag, '1'],
  ]).toString();
  const url = `${runtime.profile.origins.edgeVideoUpload}${runtime.profile.paths.videoUploadStart}?${startQuery}`;
  const raw = await runtime.http.requestRaw({
    method: 'POST', url, headers: sessionCtx.cookieHeader.length > 0 ? { Cookie: sessionCtx.cookieHeader } : {},
    body: buildStartForm(sessionCtx, runtime.profile, options.size, waterfallId, sessionId, targetId, source, entryPoint, extension),
    responseType: 'text',
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  const videoId = extractVideoId(raw, runtime.profile);
  if (videoId === undefined) throw new MetaGraphError({ category: 'upstream', message: 'Video upload start did not return a video_id' });
  return {
    videoId, sessionId, waterfallId, size: Math.floor(options.size), extension, targetId, source, entryPoint,
    transferQueryParams: buildMediaQueryParams(sessionCtx, runtime.profile).toString(), cookieHeader: sessionCtx.cookieHeader,
  };
}

function deriveOriginFromServiceName(baseOrigin: string, serviceName: string | undefined): string {
  if (serviceName === undefined) return baseOrigin;
  const trimmed = serviceName.trim();
  if (!SAFE_HOST_LABEL_PATTERN.test(trimmed)) return baseOrigin;
  try {
    const parsed = new URL(baseOrigin);
    const parts = parsed.hostname.split('.');
    if (parts.length < 3) return baseOrigin;
    parts[0] = trimmed;
    parsed.hostname = parts.join('.');
    return parsed.origin;
  } catch {
    return baseOrigin;
  }
}

function parseUploaderConfigRecord(data: unknown): Record<string, unknown> | undefined {
  if (isRecord(data)) return data;
  if (typeof data !== 'string' || data.trim().length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(data);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function resolveTransferOrigin(
  ctx: DomainContext,
  profile: WireProfile,
  session: VideoUploadSession,
  uploadFrom: VideoUploadFrom,
  explicitOrigin: string | undefined,
  callOpts?: DomainCallOptions,
): Promise<string> {
  if (explicitOrigin !== undefined && explicitOrigin.trim().length > 0) return explicitOrigin.trim();
  try {
    const result = await ctx.executor.execute('posts.videoUploaderConfig', { target_id: session.targetId, upload_from: uploadFrom }, toExecuteOptions(callOpts));
    const record = parseUploaderConfigRecord(result.data) ?? parseUploaderConfigRecord(readString(result.raw.mergedData, 'video_uploader_config'));
    return deriveOriginFromServiceName(profile.origins.videoUpload, record !== undefined ? readString(record, 'resumable_service_name') : undefined);
  } catch (error: unknown) {
    if (error instanceof MetaGraphError && (error.category === 'aborted' || error.category === 'auth' || error.category === 'checkpoint')) throw error;
    return profile.origins.videoUpload;
  }
}

function extractReceiptHandle(body: unknown): string | undefined {
  if (isRecord(body)) {
    const direct = readString(body, 'h') ?? (isRecord(body['payload']) ? readString(body['payload'], 'h') : undefined);
    return direct !== undefined && direct.trim().length > 0 ? direct.replace(/\\n/g, '\n').trim() : undefined;
  }
  if (typeof body !== 'string') return undefined;
  const rawHandle = RECEIPT_HANDLE_PATTERN.exec(body)?.[1];
  return rawHandle !== undefined && rawHandle.trim().length > 0 ? rawHandle.replace(/\\n/g, '\n').trim() : undefined;
}

function buildTransferHeaders(session: VideoUploadSession, byteLength: number, fileName: string, mimeType: string): Record<string, string> {
  return {
    offset: '0', product_media_id: session.videoId, composer_session_id: session.sessionId,
    start_offset: '0', end_offset: String(session.size), 'x-entity-length': String(byteLength),
    'x-entity-name': fileName, 'x-entity-type': mimeType, 'x-total-asset-size': String(byteLength),
    ...(session.cookieHeader.length > 0 ? { Cookie: session.cookieHeader } : {}),
  };
}

function computeUploadTimeoutMs(byteLength: number, explicit?: number): number {
  if (explicit !== undefined && Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  return Math.max(MIN_UPLOAD_TIMEOUT_MS, Math.min(MAX_UPLOAD_TIMEOUT_MS, Math.round((byteLength / (5 * 1024 * 1024)) * 1_500))) + 180_000;
}

async function performSingleTransferAttempt(
  runtime: MediaRuntimeDeps,
  transferUrl: string,
  session: VideoUploadSession,
  bytes: Buffer,
  options: VideoTransferOptions | undefined,
): Promise<string> {
  const baseHeaders = buildTransferHeaders(session, bytes.byteLength, options?.fileName ?? `${Date.now()}.${session.extension}`, options?.mimeType ?? 'video/mp4');
  const handshake = await runtime.http.requestRaw({
    method: 'GET', url: transferUrl, headers: baseHeaders, responseType: 'text', timeoutMs: 30_000,
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (handshake.status >= 400) throw classifyHttpStatus(handshake.status, String(handshake.body ?? ''), handshake.finalUrl);
  const handshakeDelay = normalizePositiveCount(options?.handshakeDelayMs, DEFAULT_HANDSHAKE_DELAY_MS, 0);
  if (handshakeDelay > 0) await sleepAbortable(handshakeDelay, options?.signal);

  const postRes = await runtime.http.requestRaw({
    method: 'POST', url: transferUrl, body: bytes, responseType: 'text',
    headers: { ...baseHeaders, 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength) },
    timeoutMs: computeUploadTimeoutMs(bytes.byteLength, options?.timeoutMs),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (postRes.status >= 400) throw classifyHttpStatus(postRes.status, String(postRes.body ?? ''), postRes.finalUrl);
  const handle = extractReceiptHandle(postRes.body);
  if (handle === undefined) throw new MetaGraphError({ category: 'upstream', message: 'Video transfer response did not include receipt handle', retryable: true });
  return handle;
}

async function attemptTransferWithRetryGuard(
  runtime: MediaRuntimeDeps,
  transferUrl: string,
  session: VideoUploadSession,
  bytes: Buffer,
  options: VideoTransferOptions | undefined,
  isLastAttempt: boolean,
): Promise<string | undefined> {
  try {
    return await performSingleTransferAttempt(runtime, transferUrl, session, bytes, options);
  } catch (error: unknown) {
    const retryable = error instanceof MetaGraphError && error.retryable && (error.category === 'network' || error.category === 'upstream');
    if (!retryable || isLastAttempt) throw error;
    return undefined;
  }
}

/** Step 2: Runs handshake GET + binary POST transfer with bounded retries for missing receipt or transient reset. */
export async function transferVideoBytes(
  ctx: DomainContext,
  session: VideoUploadSession,
  bytes: Buffer,
  options?: VideoTransferOptions,
  callOpts?: DomainCallOptions,
): Promise<VideoTransferReceipt> {
  if (bytes.byteLength === 0) throw new MetaGraphError({ category: 'validation', message: 'Video payload buffer must not be empty' });
  const runtime = requireMediaRuntime(ctx);
  const uploadFrom = options?.uploadFrom ?? (session.source === 'comment' ? 'feed_story' : 'group');
  const origin = await resolveTransferOrigin(ctx, runtime.profile, session, uploadFrom, options?.resumableServiceOrigin, callOpts);
  const querySuffix = session.transferQueryParams.length > 0 ? `?${session.transferQueryParams}` : '';
  const transferUrl = `${origin}${runtime.profile.paths.videoUploadTransferPrefix}${randomUUID().replace(/-/g, '')}${querySuffix}`;
  const maxAttempts = normalizePositiveCount(options?.maxAttempts, DEFAULT_TRANSFER_ATTEMPTS, 1);
  const retryDelayMs = normalizePositiveCount(options?.retryDelayMs, DEFAULT_RETRY_DELAY_MS, 0);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1 && retryDelayMs > 0) await sleepAbortable(retryDelayMs, options?.signal);
    const handle = await attemptTransferWithRetryGuard(runtime, transferUrl, session, bytes, options, attempt >= maxAttempts);
    if (handle === undefined) continue;
    options?.onProgress?.({ loadedBytes: bytes.byteLength, totalBytes: bytes.byteLength, percent: 100 });
    return { handle, attempts: attempt, transferUrl };
  }
  throw new MetaGraphError({ category: 'upstream', message: 'Video byte transfer exhausted retry budget' });
}

/** Step 3: Finalizes a resumable video upload by submitting the receipt handle under `videoChunkField`. */
export async function receiveVideoUpload(ctx: DomainContext, session: VideoUploadSession, receiptHandle: string, options?: VideoReceiveOptions): Promise<string> {
  const cleanHandle = requireNonEmpty(receiptHandle, 'receiptHandle');
  const runtime = requireMediaRuntime(ctx);
  const receiveParams = new URLSearchParams({
    [runtime.profile.formKeys.actorId]: session.targetId, [runtime.profile.formKeys.asyncFlag]: '1',
    composer_session_id: session.sessionId, video_id: session.videoId, start_offset: '0', end_offset: String(session.size),
    source: session.source, target_id: session.targetId, waterfall_id: session.waterfallId, composer_entry_point_ref: session.entryPoint,
    has_file_been_replaced: 'false', supports_chunking: 'true', partition_start_offset: '0', partition_end_offset: String(session.size),
  });
  const extraQuery = session.transferQueryParams.length > 0 ? `&${session.transferQueryParams}` : '';
  const url = `${runtime.profile.origins.edgeVideoUpload}${runtime.profile.paths.videoUploadReceive}?${receiveParams.toString()}${extraQuery}`;
  const raw = await runtime.http.requestRaw({
    method: 'POST', url,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(session.cookieHeader.length > 0 ? { Cookie: session.cookieHeader } : {}) },
    body: new URLSearchParams([[runtime.profile.formKeys.videoChunkField, cleanHandle]]).toString(),
    responseType: 'text',
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  parseWireResponse(raw, { profile: runtime.profile });
  return session.videoId;
}
