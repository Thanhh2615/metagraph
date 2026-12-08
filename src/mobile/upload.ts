import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, parse as parsePath, resolve } from 'node:path';
import FormData from 'form-data';
import { MetaGraphError } from '../core/protocol/errors.js';
import { isRecord, readString } from '../core/utils/guard.js';
import { getMimeType } from '../core/utils/mime.js';
import { parseMediaCaptionSpec, readSafeMediaFile } from '../domains/media/file-guard.js';
import type { MediaFileGuardOptions, SafeMediaFile } from '../domains/media/types.js';
import type { MobileHttpClient } from './client.js';
import { classifyMobileErrors, parseMobileFrames } from './screen-parser.js';
import type {
  MobileFileIdentity, MobileMediaBatchResult, MobilePhotoAttachment,
  MobileUploadPhotoInput, MobileUploadPhotoResult,
} from './types.js';

export interface MobileVideoMetadata {
  readonly videoWidth?: number;
  readonly videoHeight?: number;
  readonly videoDurationMs?: number;
  readonly videoCodecType?: string;
  readonly videoBitRateBps?: number;
  readonly videoRotationAngle?: number;
  readonly audioCodecType?: string;
  readonly audioBitRateBps?: number;
}

export interface MobileVideoStartOptions {
  readonly userId: string;
  readonly fileSize: number;
  readonly composerSessionId?: string;
  readonly videoWaterfallId?: string;
  readonly spherical?: boolean;
  readonly published?: boolean;
  readonly locale?: string;
  readonly clientCountryCode?: string;
  readonly videoMetadata?: MobileVideoMetadata;
}

export interface MobileVideoStartResult {
  readonly success: boolean;
  readonly videoId?: string;
  readonly uploadSessionId?: string;
  readonly startOffset?: string;
  readonly endOffset?: string;
  readonly error?: string;
}

export interface MobileVideoConnectOptions {
  readonly entityHash: string;
  readonly entityDigest: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly timestamp: number;
  readonly videoWaterfallId: string;
  readonly videoId: string;
}

export interface MobileVideoConnectResult {
  readonly success: boolean;
  readonly dc?: string;
  readonly offset?: number;
  readonly error?: string;
}

export interface MobileVideoChunkOptions {
  readonly entityHash: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly timestamp: number;
  readonly fullWaterfallId: string;
  readonly videoData: Buffer;
  readonly offset: number;
  readonly entityType?: string;
}

export interface MobileVideoChunkResult {
  readonly success: boolean;
  readonly handle?: string;
  readonly error?: string;
}

export interface MobileVideoTransferOptions {
  readonly userId: string;
  readonly composerSessionId: string;
  readonly uploadSessionId: string;
  readonly handleToken: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly videoWaterfallId: string;
  readonly locale?: string;
  readonly clientCountryCode?: string;
}

export interface MobileVideoTransferResult {
  readonly success: boolean;
  readonly startOffset?: string;
  readonly endOffset?: string;
  readonly isComplete?: boolean;
  readonly error?: string;
}

export interface MobileUploadVideoResult {
  readonly success: boolean;
  readonly videoId?: string;
  readonly identity?: MobileFileIdentity;
  readonly error?: string;
}

const POSITIVE_ID = /^[1-9]\d*$/;
const NON_NEGATIVE_INT = /^\d+$/;
const SAFE_ENTITY_HASH = /^[A-Za-z0-9_.-]{1,128}$/;

function parseOffset(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && NON_NEGATIVE_INT.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function buildVideoEntityName(
  entityHash: string, startOffset: number, endOffset: number, timestamp: number,
): string | null {
  if (!SAFE_ENTITY_HASH.test(entityHash) || entityHash.includes('..')) return null;
  const validRange = parseOffset(startOffset) !== null && parseOffset(endOffset) !== null;
  if (!validRange || !Number.isSafeInteger(timestamp) || timestamp < 0) return null;
  return `${entityHash}-${startOffset}-${endOffset}-${timestamp}-${timestamp}`;
}

function buildFormData(fields: Readonly<Record<string, string>>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return form;
}

function readErrorMessage(payload: Record<string, unknown>, fallback: string): string {
  const err = payload['error'];
  return (isRecord(err) ? readString(err, 'message')?.trim() : undefined) || fallback;
}

/** Returns `true` when any ancestor directory of `targetPath` is a symbolic link. */
export async function hasSymlinkAncestor(targetPath: string): Promise<boolean> {
  const resolved = resolve(targetPath);
  const root = parsePath(resolved).root;
  let current = dirname(resolved);
  while (current.length > 0 && current !== root && current !== dirname(current)) {
    if ((await lstat(current)).isSymbolicLink()) return true;
    current = dirname(current);
  }
  return false;
}

/**
 * Reads a local media file via `readSafeMediaFile` (symlink/TOCTOU/SHA-256 guard),
 * rejects symlink ancestor directories, and captures a canonical `MobileFileIdentity`.
 */
export async function captureSafeMediaFile(
  filePath: string, options?: MediaFileGuardOptions,
): Promise<{ readonly file: SafeMediaFile; readonly identity: MobileFileIdentity }> {
  const { filePath: cleanPath } = parseMediaCaptionSpec(filePath);
  const resolved = resolve(cleanPath);
  try {
    if (await hasSymlinkAncestor(resolved)) {
      throw new MetaGraphError({
        category: 'validation', message: 'Symlink ancestor directory is not allowed for media uploads',
      });
    }
    const before = await lstat(resolved);
    const file = await readSafeMediaFile(resolved, options);
    const after = await lstat(resolved);
    const unchanged =
      before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
      before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs && after.size === file.size;
    if (!unchanged) {
      throw new MetaGraphError({
        category: 'validation', message: 'Media file changed during identity capture (TOCTOU)',
      });
    }
    const identity: MobileFileIdentity = {
      path: await realpath(resolved), dev: after.dev, ino: after.ino,
      size: after.size, mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs, sha256: file.sha256,
    };
    return { file, identity };
  } catch (error: unknown) {
    if (error instanceof MetaGraphError) throw error;
    throw new MetaGraphError({
      category: 'validation', message: `Media file is not accessible: ${resolved}`, cause: error,
    });
  }
}

function validateBufferSize(byteLength: number, maxBytes: number | undefined): string | null {
  if (maxBytes === undefined) return null;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return 'maxBytes must be a positive finite number';
  return byteLength > Math.floor(maxBytes) ? 'Photo bytes exceed maxBytes limit' : null;
}

async function resolvePhotoBytes(
  input: MobileUploadPhotoInput,
): Promise<
  | { readonly bytes: Buffer; readonly contentType: string; readonly identity?: MobileFileIdentity }
  | { readonly error: string }
> {
  if (input.filePath !== undefined) {
    const captured = await captureSafeMediaFile(input.filePath, {
      allowedMimePrefixes: ['image/'],
      ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
    });
    return { bytes: captured.file.bytes, contentType: captured.file.mimeType, identity: captured.identity };
  }
  if (input.imageBytes === undefined || input.imageBytes.byteLength === 0) {
    return { error: 'Photo upload requires filePath or non-empty imageBytes' };
  }
  const sizeErr = validateBufferSize(input.imageBytes.byteLength, input.maxBytes);
  return sizeErr !== null
    ? { error: sizeErr }
    : { bytes: input.imageBytes, contentType: input.mimeType ?? 'image/jpeg' };
}

/** Uploads a single unpublished mobile photo via multipart `form-data` (`retryPolicy: 'never'`). */
export async function uploadPhoto(
  client: MobileHttpClient, input: MobileUploadPhotoInput,
): Promise<MobileUploadPhotoResult> {
  const guard = client.captureSessionGuard();
  if (!guard()) return { success: false, error: 'Mobile session stopped' };
  try {
    const media = await resolvePhotoBytes(input);
    if ('error' in media) return { success: false, error: media.error };
    if (!guard()) return { success: false, error: 'Mobile session stopped' };
    const profile = client.getProfile();
    const fk = profile.formKeys;
    const h = profile.headers;
    const composerSessionId = input.composerSessionId ?? randomUUID();
    const formData = buildFormData({
      published: 'false', audience_exp: 'true', qn: composerSessionId,
      composer_session_id: composerSessionId, idempotence_token: `${composerSessionId}_${Date.now()}_0`,
      source_type: input.sourceType ?? 'newsfeed', locale: client.getLocale(),
      client_country_code: client.getCountryCode(), [fk.friendlyName]: 'upload-photo',
      [fk.callerClass]: 'MultiPhotoUploader',
    });
    formData.append('source', media.bytes, { filename: `${randomUUID()}.tmp`, contentType: media.contentType });
    const frames = await client.uploadCall({
      url: `${profile.origins.graph}${profile.paths.photoUpload}`, formData, retryPolicy: 'never',
      customHeaders: {
        [h.friendlyName]: 'upload-photo', [h.requestAnalyticsTags]: 'MULTIMEDIA',
        [h.routingMetadata]: 'cached=0;state=NO_MATCH', [h.region]: 'FRC', request_token: randomUUID(),
      },
    });
    const payload = frames[0];
    if (!guard()) return { success: false, error: 'Mobile session stopped' };
    if (payload === undefined) return { success: false, error: 'Unknown photo upload result' };
    const errClass = classifyMobileErrors(payload);
    if (errClass === 'rejected') return { success: false, error: readErrorMessage(payload, 'Photo upload rejected') };
    if (errClass === 'unknown') return { success: false, error: 'Unknown photo upload result' };
    const photoId = readString(payload, 'id')?.trim();
    if (!photoId) return { success: false, error: 'Missing photo id in upload response' };
    return { success: true, photoId, ...(media.identity !== undefined ? { identity: media.identity } : {}) };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : 'Photo upload failed' };
  }
}

function serializeVideoSettings(meta: MobileVideoMetadata): string {
  const entries = [
    `video_height=${meta.videoHeight ?? 2048}`, `video_duration_milliseconds=${meta.videoDurationMs ?? 11}`,
    `video_codec_type=${meta.videoCodecType ?? 'avc1'}`, `audio_bit_rate_bps=${meta.audioBitRateBps ?? -1}`,
    `video_bit_rate_bps=${meta.videoBitRateBps ?? 2431760}`, `video_rotation_angle=${meta.videoRotationAngle ?? 0}`,
    `video_width=${meta.videoWidth ?? 1080}`, `audio_codec_type=${meta.audioCodecType ?? 'null'}`,
  ];
  return JSON.stringify({
    nameValuePairs: {
      upload_settings_version: 'v0.1', video: `{${entries.join(', ')}}`, context: '{source_type=newsfeed}',
    },
  });
}

/** Step 1: Initializes a chunked mobile video upload session (`retryPolicy: 'never'`). */
export async function uploadVideoStart(
  client: MobileHttpClient, options: MobileVideoStartOptions,
): Promise<MobileVideoStartResult> {
  const guard = client.captureSessionGuard();
  const userId = options.userId.trim();
  if (!POSITIVE_ID.test(userId) || !Number.isSafeInteger(options.fileSize) || options.fileSize <= 0) {
    return { success: false, error: 'Invalid video start input' };
  }
  const profile = client.getProfile();
  const h = profile.headers;
  const formData = buildFormData({
    upload_phase: 'start', composer_session_id: options.composerSessionId ?? randomUUID(),
    spherical: String(options.spherical ?? false), published: String(options.published ?? true),
    upload_setting_properties: serializeVideoSettings(options.videoMetadata ?? {}),
    file_size: String(options.fileSize), locale: options.locale ?? client.getLocale(),
    client_country_code: options.clientCountryCode ?? client.getCountryCode(),
    [profile.formKeys.friendlyName]: 'upload-video-chunk-user-auth-start',
    [profile.formKeys.callerClass]: 'UploadRequestPostMethod',
  });
  const frames = await client.uploadCall({
    url: `${profile.origins.videoUpload}${profile.paths.videoUploadVersionPrefix}/${userId}/videos`,
    formData, retryPolicy: 'never',
    customHeaders: {
      [h.friendlyName]: 'upload-video-chunk-user-auth-start',
      [h.videoUploadMethod]: 'chunked', [h.videoWaterfallId]: options.videoWaterfallId ?? randomUUID(),
    },
  });
  const payload = frames[0];
  if (!guard()) return { success: false, error: 'Mobile session stopped' };
  if (payload === undefined || classifyMobileErrors(payload) !== 'none') {
    return { success: false, error: 'Video start rejected' };
  }
  const videoId = readString(payload, 'video_id')?.trim();
  const uploadSessionId = readString(payload, 'upload_session_id')?.trim();
  const start = parseOffset(payload['start_offset']);
  const end = parseOffset(payload['end_offset']);
  if (!videoId || !uploadSessionId || start === null || end === null || start > end || end > options.fileSize) {
    return { success: false, error: 'Invalid video start response' };
  }
  return { success: true, videoId, uploadSessionId, startOffset: String(start), endOffset: String(end) };
}

/** Step 2: Handshakes with the resumable video upload endpoint (`retryPolicy: 'never'`). */
export async function connectVideoUploadServer(
  client: MobileHttpClient, options: MobileVideoConnectOptions,
): Promise<MobileVideoConnectResult> {
  const guard = client.captureSessionGuard();
  const entityName = buildVideoEntityName(
    options.entityHash, options.startOffset, options.endOffset, options.timestamp,
  );
  if (entityName === null) return { success: false, error: 'Invalid video upload entity parameters' };
  const profile = client.getProfile();
  const fullWaterfallId = `${options.videoWaterfallId}_${profile.videoWaterfallTag}_${options.videoId}`;
  const raw = await client.getCall({
    url: `${profile.origins.resumableUpload}${profile.videoPathPrefix}${entityName}`, retryPolicy: 'never',
    customHeaders: {
      'X-Entity-Digest': `sha256 ${options.entityDigest}`, [profile.headers.videoWaterfallId]: fullWaterfallId,
    },
  });
  if (!guard()) return { success: false, error: 'Mobile session stopped' };
  let payload: Record<string, unknown> | undefined;
  try {
    payload = parseMobileFrames(raw)[0];
  } catch {
    payload = undefined;
  }
  const dc = payload !== undefined ? readString(payload, 'dc')?.trim() : undefined;
  const offset = payload !== undefined ? parseOffset(payload['offset']) : null;
  return payload !== undefined && classifyMobileErrors(payload) === 'none' && dc && offset !== null
    ? { success: true, dc, offset }
    : { success: false, error: 'Invalid upload server response' };
}

/** Step 3: Streams binary video chunk bytes (`retryPolicy: 'never'`). */
export async function uploadVideoChunk(
  client: MobileHttpClient, options: MobileVideoChunkOptions,
): Promise<MobileVideoChunkResult> {
  const guard = client.captureSessionGuard();
  const entityName = buildVideoEntityName(
    options.entityHash, options.startOffset, options.endOffset, options.timestamp,
  );
  if (entityName === null || parseOffset(options.offset) === null) {
    return { success: false, error: 'Invalid upload chunk parameters' };
  }
  const profile = client.getProfile();
  const h = profile.headers;
  const frames = await client.postBinaryCall({
    url: `${profile.origins.resumableUpload}${profile.videoPathPrefix}${entityName}`,
    data: options.videoData, retryPolicy: 'never',
    customHeaders: {
      'X-Entity-Name': entityName, 'X-Entity-Type': options.entityType ?? 'video/mp4',
      'X-Entity-Length': String(options.videoData.length), Offset: String(options.offset),
      [h.videoWaterfallId]: options.fullWaterfallId, [h.proberUploadId]: options.fullWaterfallId,
      [h.proberUploadTrigger]: 'vod', [h.friendlyName]: 'Resumable-Upload-Post',
      'Content-Length': String(options.videoData.length),
    },
  });
  const payload = frames[0];
  if (!guard()) return { success: false, error: 'Mobile session stopped' };
  if (payload === undefined || classifyMobileErrors(payload) !== 'none') {
    return { success: false, error: 'Video chunk rejected' };
  }
  const handle = readString(payload, 'h')?.trim();
  return handle ? { success: true, handle } : { success: false, error: 'No handle returned from upload' };
}

/** Step 4: Confirms the transferred video chunk range (`retryPolicy: 'never'`). */
export async function uploadVideoTransfer(
  client: MobileHttpClient, options: MobileVideoTransferOptions,
): Promise<MobileVideoTransferResult> {
  const guard = client.captureSessionGuard();
  const userId = options.userId.trim();
  const expectedStart = parseOffset(options.startOffset);
  const expectedEnd = parseOffset(options.endOffset);
  if (!POSITIVE_ID.test(userId) || expectedStart === null || expectedEnd === null || expectedStart > expectedEnd) {
    return { success: false, error: 'Invalid video transfer input' };
  }
  const profile = client.getProfile();
  const h = profile.headers;
  const segmentMeta = JSON.stringify({
    segment_type: '3', segment_start_offset: String(options.startOffset), segment_end_offset: String(options.endOffset),
  });
  const formData = buildFormData({
    upload_phase: 'transfer', composer_session_id: options.composerSessionId, upload_speed: '0.0',
    upload_session_id: options.uploadSessionId, [profile.videoChunkField]: options.handleToken,
    metadata: segmentMeta, start_offset: String(options.startOffset),
    partition_start_offset: String(options.startOffset), end_offset: String(options.endOffset),
    partition_end_offset: String(options.endOffset), target: userId,
    locale: options.locale ?? client.getLocale(),
    client_country_code: options.clientCountryCode ?? client.getCountryCode(),
    [profile.formKeys.friendlyName]: 'upload-video-chunk-user-auth-transfer',
    [profile.formKeys.callerClass]: 'UploadRequestPostMethod',
  });
  const frames = await client.uploadCall({
    url: `${profile.origins.videoUpload}${profile.paths.videoUploadVersionPrefix}/${userId}/videos`,
    formData, retryPolicy: 'never',
    customHeaders: {
      [h.friendlyName]: 'upload-video-chunk-user-auth-transfer',
      [h.videoUploadMethod]: 'chunked', [h.videoWaterfallId]: options.videoWaterfallId,
    },
  });
  const payload = frames[0];
  if (!guard()) return { success: false, error: 'Mobile session stopped' };
  if (payload === undefined || classifyMobileErrors(payload) !== 'none') {
    return { success: false, error: 'Video transfer rejected' };
  }
  const start = parseOffset(payload['start_offset']);
  const end = parseOffset(payload['end_offset']);
  if (start === null || end === null || start < expectedStart || start > end || end > expectedEnd) {
    return { success: false, error: 'Invalid video transfer offsets' };
  }
  return {
    success: true, startOffset: String(start), endOffset: String(end),
    isComplete: start === end && end === expectedEnd,
  };
}

/** Runs the full 4-step chunked video upload using `readSafeMediaFile` verification. */
export async function uploadVideoComplete(
  client: MobileHttpClient, userId: string, videoPath: string,
  options?: { readonly maxBytes?: number; readonly metadata?: MobileVideoMetadata },
): Promise<MobileUploadVideoResult> {
  const guard = client.captureSessionGuard();
  try {
    const { file, identity } = await captureSafeMediaFile(videoPath, {
      allowedMimePrefixes: ['video/'], ...(options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
    });
    const entityHash = createHash('md5').update(file.bytes).digest('hex');
    const entityDigest = Buffer.from(file.sha256, 'hex').toString('base64');
    const sessionId = randomUUID();
    const start = await uploadVideoStart(client, {
      userId, fileSize: file.size, composerSessionId: sessionId, videoWaterfallId: sessionId,
      ...(options?.metadata !== undefined ? { videoMetadata: options.metadata } : {}),
    });
    const startInvalid =
      !start.success || !start.videoId || !start.uploadSessionId ||
      start.startOffset !== '0' || start.endOffset !== String(file.size) || !guard();
    if (startInvalid) return { success: false, error: start.error ?? 'Unsupported or failed video upload start' };
    const timestamp = Date.now();
    const conn = await connectVideoUploadServer(client, {
      entityHash, entityDigest, startOffset: 0, endOffset: file.size,
      timestamp, videoWaterfallId: sessionId, videoId: start.videoId,
    });
    if (!conn.success || conn.offset !== 0 || !guard()) {
      return { success: false, error: conn.error ?? 'Failed upload server handshake' };
    }
    const fullWaterfallId = `${sessionId}_${client.getProfile().videoWaterfallTag}_${start.videoId}`;
    const chunk = await uploadVideoChunk(client, {
      entityHash, startOffset: 0, endOffset: file.size, timestamp, fullWaterfallId,
      videoData: file.bytes, offset: conn.offset, entityType: file.mimeType,
    });
    if (!chunk.success || !chunk.handle || !guard()) {
      return { success: false, error: chunk.error ?? 'Failed video chunk upload' };
    }
    const xfer = await uploadVideoTransfer(client, {
      userId, composerSessionId: sessionId, uploadSessionId: start.uploadSessionId,
      handleToken: chunk.handle, startOffset: 0, endOffset: file.size, videoWaterfallId: sessionId,
    });
    if (!xfer.success || !xfer.isComplete || !guard()) {
      return { success: false, error: xfer.error ?? 'Failed video transfer confirmation' };
    }
    return { success: true, videoId: start.videoId, identity };
  } catch (error: unknown) {
    return { success: false, error: error instanceof Error ? error.message : 'Video upload failed' };
  }
}

/** Uploads a batch of local photo paths all-or-nothing, rejecting video paths explicitly. */
export async function uploadPhotoBatch(
  client: MobileHttpClient, filePaths: readonly string[],
  options?: { readonly maxBytes?: number; readonly sourceType?: string },
): Promise<MobileMediaBatchResult> {
  const guard = client.captureSessionGuard();
  for (const rawPath of filePaths) {
    const clean = rawPath.split('|')[0]?.trim() ?? '';
    if (clean.length > 0 && getMimeType(clean).startsWith('video/')) {
      return {
        success: false, attachments: [], fileIdentities: [],
        unsupported: 'video', error: 'Video batch attachments are unsupported',
      };
    }
  }
  const attachments: MobilePhotoAttachment[] = [];
  const fileIdentities: MobileFileIdentity[] = [];
  for (const rawPath of filePaths) {
    if (!guard()) return { success: false, attachments: [], fileIdentities: [], error: 'Mobile session stopped' };
    const res = await uploadPhoto(client, {
      filePath: rawPath,
      ...(options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
      ...(options?.sourceType !== undefined ? { sourceType: options.sourceType } : {}),
    });
    if (!res.success || !res.photoId) {
      return { success: false, attachments: [], fileIdentities: [], error: res.error ?? 'Photo upload failed' };
    }
    attachments.push({ photo: { id: res.photoId } });
    if (res.identity !== undefined) fileIdentities.push(res.identity);
  }
  return { success: true, attachments, fileIdentities };
}
