import { randomUUID } from 'node:crypto';
import FormData from 'form-data';
import { MetaGraphError } from '../../core/protocol/errors.js';
import { parseWireResponse, type RawWireResponse } from '../../core/protocol/response-parser.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../../core/protocol/wire-profile.js';
import type { SessionContext, SessionStore } from '../../core/session/session-store.js';
import { formatRequestCounter } from '../../core/session/token-extractor.js';
import type { HttpTransport } from '../../core/transport/http-transport.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import { readSafeMediaFile } from './file-guard.js';
import type {
  CheckpointMediaUploadResult,
  MediaAttachment,
  PhotoUploadTarget,
  SafeMediaFile,
  UploadCheckpointMediaInput,
  UploadedPhoto,
  UploadPhotoInput,
} from './types.js';

const STOP_CATEGORIES: ReadonlySet<string> = new Set(['aborted', 'auth', 'checkpoint', 'rate_limit']);

/** Resolved HTTP + Session + WireProfile dependencies required by media transfers. */
export interface MediaRuntimeDeps {
  readonly http: HttpTransport;
  readonly session: SessionStore;
  readonly profile: WireProfile;
}

/** Validates that `DomainContext` carries both `HttpTransport` and `SessionStore`. */
export function requireMediaRuntime(ctx: DomainContext): MediaRuntimeDeps {
  if (ctx.http === undefined) throw new MetaGraphError({ category: 'validation', message: 'Media operations require HttpTransport in DomainContext' });
  if (ctx.session === undefined) throw new MetaGraphError({ category: 'validation', message: 'Media operations require SessionStore in DomainContext' });
  return { http: ctx.http, session: ctx.session, profile: ctx.profile ?? DEFAULT_WIRE_PROFILE };
}

/** Ensures an active authenticated web `SessionContext` honoring caller actor expectations. */
export async function ensureMediaSession(runtime: MediaRuntimeDeps, callOpts?: DomainCallOptions, signal?: AbortSignal): Promise<SessionContext> {
  const expectedActorId = callOpts?.expectedActorId ?? callOpts?.actorId;
  const effectiveSignal = signal ?? callOpts?.signal;
  return runtime.session.ensureContext({
    channel: 'web',
    ...(expectedActorId !== undefined ? { expectedActorId } : {}),
    ...(effectiveSignal !== undefined ? { signal: effectiveSignal } : {}),
  });
}

/** Builds standard protocol query parameters from `SessionContext` and `WireProfile`. */
export function buildMediaQueryParams(sessionCtx: SessionContext, profile: WireProfile, extra?: Readonly<Record<string, string>>): URLSearchParams {
  const { formKeys: fk } = profile;
  const { tokens: tok } = sessionCtx;
  const params = new URLSearchParams();
  const entries: ReadonlyArray<readonly [string, string | undefined]> = [
    [fk.actorId, sessionCtx.activeActorId], [fk.userId, sessionCtx.userId], [fk.asyncFlag, '1'],
    [fk.reqCounter, formatRequestCounter(tok.reqSeq)], [fk.hasteSession, tok.hasteSession], ['dpr', '1'],
    [fk.ccg, 'EXCELLENT'], [fk.rev, tok.rev], [fk.hsi, tok.hsi], [fk.csrfToken, tok.csrfToken],
    [fk.jazoest, tok.jazoest], [fk.spinR, tok.spinR], [fk.spinB, tok.spinB], [fk.spinT, tok.spinT],
    [fk.lsdToken, tok.lsdToken], [fk.serverTimestamps, 'true'],
  ];
  for (const [key, value] of entries) {
    if (value !== undefined && value.length > 0) params.set(key, value);
  }
  if (extra !== undefined) {
    for (const [key, value] of Object.entries(extra)) params.set(key, value);
  }
  return params;
}

function readIdCandidate(record: Record<string, unknown>, key: string): string | undefined {
  const str = readString(record, key)?.trim();
  if (str !== undefined && str.length > 0) return str;
  const raw = record[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : undefined;
}

function extractPhotoPayload(raw: RawWireResponse, profile: WireProfile): { readonly photoId: string; readonly imageUrl?: string } | undefined {
  const parsed = parseWireResponse(raw, { profile });
  const root = parsed.frames[0];
  if (!isRecord(root)) return undefined;
  const payload = isRecord(root['payload']) ? root['payload'] : root;
  const photoId = readIdCandidate(payload, profile.formKeys.photoIdField) ?? readIdCandidate(payload, 'photoID') ?? readIdCandidate(payload, 'id');
  if (photoId === undefined) return undefined;
  const imageUrl = readString(payload, 'imageSrc') ?? readString(payload, 'uri');
  return { photoId, ...(imageUrl !== undefined && imageUrl.length > 0 ? { imageUrl } : {}) };
}

function buildPhotoForm(file: SafeMediaFile, target: PhotoUploadTarget, sessionCtx: SessionContext, profile: WireProfile): FormData {
  const form = new FormData();
  if (target === 'business') {
    form.append('farr', file.bytes, { filename: file.fileName, contentType: file.mimeType });
    form.append('source', '8');
    form.append('profile_id', sessionCtx.activeActorId);
    form.append('waterfallxapp', profile.formKeys.waterfallApp);
    form.append('upload_id', '1024');
    return form;
  }
  form.append('file', file.bytes, { filename: file.fileName, contentType: file.mimeType });
  return form;
}

function resolveCandidateUploadUrls(target: PhotoUploadTarget, sessionCtx: SessionContext, profile: WireProfile): string[] {
  const query = buildMediaQueryParams(sessionCtx, profile, { source: target === 'business' ? '8' : '19', target_id: sessionCtx.activeActorId }).toString();
  const primary = `${profile.origins.upload}${profile.paths.photoUpload}?${query}`;
  const comment = `${profile.origins.web}${profile.paths.commentUpload}?${query}`;
  if (target === 'business') return [primary];
  return target === 'comment' ? [comment, primary] : [primary, comment];
}

function shouldTryNextPhotoEndpoint(error: unknown): boolean {
  if (!(error instanceof MetaGraphError)) return true;
  if (STOP_CATEGORIES.has(error.category)) return false;
  return error.category === 'stale_operation' || error.category === 'upstream' || error.category === 'parse';
}

async function tryPostPhotoCandidate(
  url: string,
  file: SafeMediaFile,
  target: PhotoUploadTarget,
  sessionCtx: SessionContext,
  runtime: MediaRuntimeDeps,
  input: UploadPhotoInput,
): Promise<{ readonly value?: { readonly photoId: string; readonly imageUrl?: string }; readonly error?: unknown }> {
  try {
    const raw = await runtime.http.requestRaw({
      method: 'POST', url, headers: sessionCtx.cookieHeader.length > 0 ? { Cookie: sessionCtx.cookieHeader } : {},
      body: buildPhotoForm(file, target, sessionCtx, runtime.profile), responseType: 'text',
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    const value = extractPhotoPayload(raw, runtime.profile);
    return value !== undefined ? { value } : {};
  } catch (error: unknown) {
    if (!shouldTryNextPhotoEndpoint(error)) throw error;
    return { error };
  }
}

/** Uploads a single local image for feed, comment, or business attachments. */
export async function uploadPhoto(ctx: DomainContext, input: UploadPhotoInput, callOpts?: DomainCallOptions): Promise<UploadedPhoto> {
  const runtime = requireMediaRuntime(ctx);
  const target: PhotoUploadTarget = input.target ?? 'feed';
  const file = await readSafeMediaFile(input.filePath, {
    allowedMimePrefixes: ['image/'], ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
  });
  const sessionCtx = await ensureMediaSession(runtime, callOpts, input.signal);
  let lastError: unknown;
  for (const url of resolveCandidateUploadUrls(target, sessionCtx, runtime.profile)) {
    const attempt = await tryPostPhotoCandidate(url, file, target, sessionCtx, runtime, input);
    if (attempt.value !== undefined) {
      return {
        photoId: attempt.value.photoId, mimeType: file.mimeType, size: file.size, sha256: file.sha256, target,
        ...(attempt.value.imageUrl !== undefined ? { imageUrl: attempt.value.imageUrl } : {}),
        ...(input.caption !== undefined && input.caption.length > 0 ? { caption: input.caption } : {}),
      };
    }
    lastError = attempt.error;
  }
  if (lastError instanceof MetaGraphError && lastError.category !== 'stale_operation') throw lastError;
  throw new MetaGraphError({ category: 'upstream', message: 'Photo upload did not return a valid photo ID' });
}

/** Uploads multiple local images sequentially while respecting `callOpts`. */
export async function uploadPhotos(ctx: DomainContext, inputs: readonly UploadPhotoInput[], callOpts?: DomainCallOptions): Promise<UploadedPhoto[]> {
  const results: UploadedPhoto[] = [];
  for (const input of inputs) results.push(await uploadPhoto(ctx, input, callOpts));
  return results;
}

function parseCheckpointResponse(raw: RawWireResponse, requestUrl: string, profile: WireProfile): string {
  try {
    const parsed = parseWireResponse(
      {
        status: raw.status, body: raw.body,
        ...(raw.headers !== undefined ? { headers: raw.headers } : {}),
        ...(raw.finalUrl !== undefined && raw.finalUrl !== requestUrl ? { finalUrl: raw.finalUrl } : {}),
      },
      { profile },
    );
    const root = parsed.frames[0];
    const handle = isRecord(root) ? (readString(root, 'h') ?? (isRecord(root['payload']) ? readString(root['payload'], 'h') : undefined)) : undefined;
    if (handle !== undefined && handle.trim().length > 0) return handle.trim();
  } catch (error: unknown) {
    if (!(error instanceof MetaGraphError) || error.category !== 'stale_operation') throw error;
  }
  throw new MetaGraphError({ category: 'upstream', message: 'Checkpoint media upload did not return a receipt handle' });
}

/** Uploads a verification image to the checkpoint media endpoint and returns its receipt handle. */
export async function uploadCheckpointMedia(ctx: DomainContext, input: UploadCheckpointMediaInput, callOpts?: DomainCallOptions): Promise<CheckpointMediaUploadResult> {
  const runtime = requireMediaRuntime(ctx);
  const file = await readSafeMediaFile(input.filePath, {
    allowedMimePrefixes: ['image/'], ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
  });
  const sessionCtx = await ensureMediaSession(runtime, callOpts, input.signal);
  const query = buildMediaQueryParams(sessionCtx, runtime.profile).toString();
  const url = `${runtime.profile.origins.videoUpload}${runtime.profile.paths.checkpointMediaUploadPrefix}${randomUUID()}?${query}`;
  const raw = await runtime.http.requestRaw({
    method: 'POST', url, body: file.bytes, responseType: 'text',
    headers: {
      'Content-Type': file.mimeType, 'X-Entity-Name': encodeURIComponent(file.fileName),
      'X-Entity-Length': String(file.size), 'X-Entity-Type': file.mimeType, offset: '0',
      ...(sessionCtx.cookieHeader.length > 0 ? { Cookie: sessionCtx.cookieHeader } : {}),
    },
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  return { handle: parseCheckpointResponse(raw, url, runtime.profile), mimeType: file.mimeType, size: file.size, sha256: file.sha256 };
}

/** Converts uploaded standard/comment photos into GraphQL composer attachment payloads. */
export function toPhotoAttachments(photos: readonly UploadedPhoto[]): MediaAttachment[] {
  return photos.map((item) => ({
    photo: { id: item.photoId, ...(item.caption !== undefined && item.caption.length > 0 ? { message: { text: item.caption } } : {}) },
  }));
}

/** Converts uploaded business photos into Business Composer attachment payloads. */
export function toBusinessPhotoAttachments(photos: readonly UploadedPhoto[]): MediaAttachment[] {
  return photos.map((item) => ({
    photo: {
      id: item.photoId,
      ...(item.imageUrl !== undefined ? { photo_link_metadata: { link: { external: { url: item.imageUrl } } } } : {}),
    },
  }));
}
