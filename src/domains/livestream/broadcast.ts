import { MetaGraphError } from '../../core/protocol/errors.js';
import { parseWireResponse } from '../../core/protocol/response-parser.js';
import { DEFAULT_WIRE_PROFILE } from '../../core/protocol/wire-profile.js';
import type { SessionContext } from '../../core/session/session-store.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  type DomainCallOptions, type DomainContext, readPath, requireNonEmpty, requirePositiveId, sleepAbortable, toExecuteOptions,
} from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { startRtmpStream, stopStream, validateRtmpTarget } from './rtmp-streamer.js';
import type {
  AttachFeaturedLinkInput, AttachFeaturedLinkResult, BroadcastCreated, BroadcastSessionInput,
  BroadcastSessionResult, BroadcastStatus, BroadcastStatusResult, CreateBroadcastInput,
  EditBroadcastMetadataInput, EditBroadcastTitleInput, EndBroadcastInput, ReadyBroadcastInput,
  RtmpStreamHandle, SendViewHeartbeatInput, ViewHeartbeatResult,
} from './types.js';

const DEFAULT_POLLS = {
  ready: { max: 10, ms: 3000 },
  liveStart: { max: 15, ms: 2000 },
  monitor: { max: 720, ms: 5000 },
} as const;

function resolveActorId(ctx: DomainContext, actorOverride?: string, options?: DomainCallOptions): string | undefined {
  const trimmed = (actorOverride ?? options?.actorId ?? ctx.session?.getActiveActorId())?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

async function executeActorMutation(
  ctx: DomainContext, operationKey: string, fields: Readonly<Record<string, unknown>>,
  actorOverride?: string, options?: DomainCallOptions,
): Promise<unknown> {
  const actorId = resolveActorId(ctx, actorOverride, options);
  const variables = { scale: 1, input: { ...fields, ...(actorId !== undefined ? { actor_id: actorId } : {}), client_mutation_id: createClientMutationId() } };
  const res = await ctx.executor.execute(operationKey, variables, toExecuteOptions(options));
  return res.data;
}

function safeReadString(target: unknown, key: string): string | undefined {
  return isRecord(target) ? readString(target, key) : undefined;
}

function buildAudienceInput(
  targetId: string | undefined, actorId: string | undefined, privacyBaseState: CreateBroadcastInput['privacyBaseState'],
): Record<string, unknown> {
  const cleanTarget = targetId?.trim();
  if (cleanTarget !== undefined && cleanTarget.length > 0 && cleanTarget !== actorId) return { to_id: cleanTarget };
  return { privacy: { allow: [], base_state: privacyBaseState ?? 'EVERYONE', deny: [], tag_expansion_state: 'UNSPECIFIED' } };
}

function extractCreatedVideo(data: unknown): { readonly videoId: string; readonly rtmpIngestUrl: string } {
  const candidate = readPath(data, ['video', 'video_create.video']) ?? data;
  const videoId = safeReadString(candidate, 'id');
  const nodes = readPath(candidate, 'input_streams.nodes');
  const rtmpIngestUrl = safeReadString(Array.isArray(nodes) ? nodes[0] : undefined, 'rtmp_ingest_url');
  if (videoId === undefined || rtmpIngestUrl === undefined) {
    throw new MetaGraphError({ category: 'schema_drift', message: 'Livestream response missing video.id or rtmp_ingest_url', retryable: false });
  }
  return { videoId, rtmpIngestUrl };
}

function extractBroadcastStatus(data: unknown): BroadcastStatus | undefined {
  return safeReadString(data, 'broadcast_status') ?? safeReadString(readPath(data, ['video', 'node']), 'broadcast_status');
}

function toStatusResult(videoId: string, broadcastStatus: BroadcastStatus, raw: unknown): BroadcastStatusResult {
  return { videoId, broadcastStatus, isLive: broadcastStatus === 'LIVE', isStopped: broadcastStatus === 'LIVE_STOPPED', raw };
}

function validateHttpUrl(rawUrl: string): string {
  const clean = requireNonEmpty(rawUrl, 'url');
  let parsed: URL;
  try { parsed = new URL(clean); } catch (cause) {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid featured link URL', retryable: false, cause });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MetaGraphError({ category: 'validation', message: 'Featured link URL must use http:// or https://', retryable: false });
  }
  return clean;
}

function appendSessionTokens(params: URLSearchParams, profile: typeof DEFAULT_WIRE_PROFILE, sessionCtx: SessionContext | undefined): void {
  if (sessionCtx === undefined) return;
  const keys = profile.formKeys;
  params.set(keys.userId, sessionCtx.userId);
  const tok = sessionCtx.tokens;
  const pairs: Array<readonly [string, string | undefined]> = [
    [keys.csrfToken, tok.csrfToken], [keys.lsdToken, tok.lsdToken], [keys.rev, tok.rev],
    [keys.hsi, tok.hsi], [keys.hasteSession, tok.hasteSession], [keys.jazoest, tok.jazoest],
  ];
  for (const [k, v] of pairs) {
    if (v !== undefined && v.length > 0) params.set(k, v);
  }
}

function buildHeartbeatForm(
  sessionCtx: SessionContext | undefined, profile: typeof DEFAULT_WIRE_PROFILE, videoId: string, input: SendViewHeartbeatInput,
): string {
  const params = new URLSearchParams();
  params.set(profile.formKeys.asyncFlag, '1');
  params.set(profile.formKeys.reqCounter, '1');
  appendSessionTokens(params, profile, sessionCtx);
  const hasToken = input.token !== undefined && input.token.trim().length > 0;
  const durationSec = Math.max(1, Math.round((input.watchDurationMs ?? 5000) / 1000));
  const payload = hasToken
    ? { pps: { ts: Math.floor(Date.now() / 1000), l: durationSec, r: input.randomSample ?? Math.random() }, ps: { mps: 1 }, si: input.sourceId ?? videoId, so: input.sourceLabel ?? 'tahoe::live_view', vi: videoId, tk: input.token, ls: true }
    : { pps: null, ps: null, si: input.sourceId ?? videoId, so: input.sourceLabel ?? 'tahoe::live_view', ls: true, vi: videoId };
  params.set('d', JSON.stringify(payload));
  return params.toString();
}

/** Creates a new RTMP livestream broadcast and returns its video ID and ingest URL. */
export async function createBroadcast(ctx: DomainContext, input: CreateBroadcastInput = {}, options?: DomainCallOptions): Promise<BroadcastCreated> {
  const actorId = resolveActorId(ctx, input.actorId, options);
  const title = input.title?.trim();
  const description = input.description?.trim();
  const data = await executeActorMutation(ctx, 'livestream.create', {
    audience: buildAudienceInput(input.targetId, actorId, input.privacyBaseState),
    broadcast_infra_type: 'RTMP', composer_creation_source: 'LIVE_PRODUCER_V2',
    enable_auto_captions: input.enableAutoCaptions ?? true, network: 'WIFI', network_quality: 'EXCELLENT',
    num_hosts: 1, set_story_share_surface_if_eligible: true, use_psk_if_enabled: false,
    video_broadcast_initial_status: 'PREVIEW',
    title: title !== undefined && title.length > 0 ? title : null,
    description: description !== undefined && description.length > 0 ? description : null,
  }, input.actorId, options);
  return { ...extractCreatedVideo(data), raw: data };
}

/** Fetches the current broadcast lifecycle status for a livestream video ID. */
export async function getBroadcastStatus(ctx: DomainContext, videoId: string, options?: DomainCallOptions): Promise<BroadcastStatusResult> {
  const cleanId = requirePositiveId(videoId, 'videoId');
  const res = await ctx.executor.execute('livestream.status', { id: cleanId }, toExecuteOptions(options));
  const status = extractBroadcastStatus(res.data);
  if (status === undefined) {
    throw new MetaGraphError({ category: 'schema_drift', message: 'Livestream status response missing broadcast_status', retryable: false });
  }
  return toStatusResult(cleanId, status, res.data);
}

/** Transitions a preview broadcast to PRE_LIVE and polls until ready for RTMP ingest. */
export async function readyBroadcast(ctx: DomainContext, input: ReadyBroadcastInput, options?: DomainCallOptions): Promise<BroadcastStatusResult> {
  const videoId = requirePositiveId(input.videoId, 'videoId');
  const data = await executeActorMutation(ctx, 'livestream.ready', { video_id: videoId }, input.actorId, options);
  const initialStatus = extractBroadcastStatus(data);
  if (initialStatus === 'PRE_LIVE' || initialStatus === 'LIVE') return toStatusResult(videoId, initialStatus, data);
  const maxPolls = Math.max(1, input.maxPolls ?? DEFAULT_POLLS.ready.max);
  const pollMs = Math.max(1, input.pollIntervalMs ?? DEFAULT_POLLS.ready.ms);
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    await sleepAbortable(pollMs, options?.signal);
    const current = await getBroadcastStatus(ctx, videoId, options);
    if (current.broadcastStatus === 'PRE_LIVE' || current.isLive) return current;
  }
  throw new MetaGraphError({ category: 'upstream', message: 'Broadcast did not become PRE_LIVE within polling budget', retryable: true });
}

/** Updates the title of an existing livestream video. */
export async function editBroadcastTitle(ctx: DomainContext, input: EditBroadcastTitleInput, options?: DomainCallOptions): Promise<unknown> {
  const videoId = requirePositiveId(input.videoId, 'videoId');
  const title = requireNonEmpty(input.title, 'title');
  return executeActorMutation(ctx, 'livestream.editTitle', { title, video_id: videoId }, input.actorId, options);
}

/** Updates the title and/or description metadata of a livestream broadcast. */
export async function editBroadcastMetadata(ctx: DomainContext, input: EditBroadcastMetadataInput, options?: DomainCallOptions): Promise<unknown> {
  const videoId = requirePositiveId(input.videoId, 'videoId');
  const title = input.title?.trim();
  const description = input.description?.trim();
  const hasTitle = title !== undefined && title.length > 0;
  const hasDescription = description !== undefined && description.length > 0;
  if (!hasTitle && !hasDescription) {
    throw new MetaGraphError({ category: 'validation', message: 'editBroadcastMetadata requires title or description', retryable: false });
  }
  const fields = { video_id: videoId, ...(hasTitle ? { title } : {}), ...(hasDescription ? { description } : {}) };
  return executeActorMutation(ctx, 'livestream.editMetadata', fields, input.actorId, options);
}

/** Ends an active livestream broadcast and returns the final broadcast status. */
export async function endBroadcast(ctx: DomainContext, input: EndBroadcastInput, options?: DomainCallOptions): Promise<BroadcastStatusResult> {
  const videoId = requirePositiveId(input.videoId, 'videoId');
  const data = await executeActorMutation(ctx, 'livestream.end', { video_id: videoId }, input.actorId, options);
  return toStatusResult(videoId, extractBroadcastStatus(data) ?? 'LIVE_STOPPED', data);
}

/** Scrapes a link title and attaches a featured/promoted link alert to a livestream. */
export async function attachFeaturedLink(ctx: DomainContext, input: AttachFeaturedLinkInput, options?: DomainCallOptions): Promise<AttachFeaturedLinkResult> {
  const videoId = requirePositiveId(input.videoId, 'videoId');
  const url = validateHttpUrl(input.url);
  const execOpts = toExecuteOptions(options);
  const scraped = await ctx.executor.execute('livestream.scrapeFeatureLink', { params: { url } }, execOpts);
  const title = safeReadString(scraped.data, 'title') ?? safeReadString(readPath(scraped.data, 'link'), 'title') ?? url;
  const promoted = await ctx.executor.execute(
    'livestream.createPromoteLinkAlert',
    { video_id: videoId, text: title, uri: url, is_live_shopping_video: null, is_persisted: true },
    execOpts,
  );
  return { videoId, url, title, raw: promoted.data };
}

/** Sends a live view heartbeat (or token bootstrap request when token is omitted) via HttpTransport. */
export async function sendViewHeartbeat(ctx: DomainContext, input: SendViewHeartbeatInput, options?: DomainCallOptions): Promise<ViewHeartbeatResult> {
  if (ctx.http === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'HttpTransport is required for sendViewHeartbeat', retryable: false });
  }
  const videoId = requirePositiveId(input.videoId, 'videoId');
  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const origin = profile.origins.web;
  const sessionCtx = ctx.session !== undefined
    ? await ctx.session.ensureContext({ channel: 'web', ...(options?.signal !== undefined ? { signal: options.signal } : {}) })
    : undefined;
  const rawRes = await ctx.http.requestRaw({
    method: 'POST',
    url: `${origin}${profile.paths.liveViewHeartbeat}`,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: origin,
      Referer: `${origin}/`,
      ...(sessionCtx !== undefined && sessionCtx.cookieHeader.length > 0 ? { Cookie: sessionCtx.cookieHeader } : {}),
    },
    body: buildHeartbeatForm(sessionCtx, profile, videoId, input),
    responseType: 'text',
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const parsed = parseWireResponse(rawRes, { profile });
  const firstFrame = parsed.frames[0];
  const nextToken = safeReadString(isRecord(firstFrame) ? readPath(firstFrame, 'payload') : undefined, 'tk') ?? safeReadString(firstFrame, 'tk');
  return { ok: nextToken !== undefined, ...(nextToken !== undefined ? { token: nextToken } : {}), raw: firstFrame ?? parsed.mergedData };
}

async function pollBroadcastWhile(
  ctx: DomainContext, videoId: string, maxPolls: number, pollMs: number,
  shouldStop: (status: BroadcastStatusResult) => boolean, sleepFirst: boolean, options?: DomainCallOptions,
): Promise<BroadcastStatusResult> {
  let latest: BroadcastStatusResult | undefined;
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    if (sleepFirst || attempt > 0) await sleepAbortable(pollMs, options?.signal);
    latest = await getBroadcastStatus(ctx, videoId, options);
    if (shouldStop(latest)) return latest;
  }
  return latest ?? getBroadcastStatus(ctx, videoId, options);
}

async function prepareSessionSetup(ctx: DomainContext, videoId: string, input: BroadcastSessionInput, options?: DomainCallOptions): Promise<void> {
  await readyBroadcast(ctx, {
    videoId, ...(input.actorId !== undefined ? { actorId: input.actorId } : {}),
    ...(input.maxReadyPolls !== undefined ? { maxPolls: input.maxReadyPolls } : {}),
    ...(input.readyPollIntervalMs !== undefined ? { pollIntervalMs: input.readyPollIntervalMs } : {}),
  }, options);
  const actorOpts = input.actorId !== undefined ? { actorId: input.actorId } : {};
  if (input.title !== undefined && input.description !== undefined) {
    await editBroadcastMetadata(ctx, { videoId, title: input.title, description: input.description, ...actorOpts }, options);
  } else if (input.title !== undefined) {
    await editBroadcastTitle(ctx, { videoId, title: input.title, ...actorOpts }, options);
  } else if (input.description !== undefined) {
    await editBroadcastMetadata(ctx, { videoId, description: input.description, ...actorOpts }, options);
  }
  if (input.featuredLinkUrl !== undefined) await attachFeaturedLink(ctx, { videoId, url: input.featuredLinkUrl }, options);
}

async function runMonitoredBroadcast(
  ctx: DomainContext, videoId: string, input: BroadcastSessionInput, handle: RtmpStreamHandle, options?: DomainCallOptions,
): Promise<BroadcastSessionResult> {
  const streamAbort = new AbortController();
  const forwardAbort = (): void => streamAbort.abort(options?.signal?.reason);
  if (options?.signal?.aborted) streamAbort.abort(options.signal.reason);
  else options?.signal?.addEventListener('abort', forwardAbort, { once: true });
  let streamError: unknown;
  void handle.done.catch((err: unknown) => {
    streamError = err;
    streamAbort.abort(err);
  });
  const sessionOpts: DomainCallOptions = options !== undefined ? { ...options, signal: streamAbort.signal } : { signal: streamAbort.signal };
  let durationTimer: ReturnType<typeof setTimeout> | undefined;
  let autoEndTask: Promise<void> | undefined;
  let autoEnded = false;
  try {
    const liveStatus = await pollBroadcastWhile(
      ctx, videoId, Math.max(1, input.maxLiveStartPolls ?? DEFAULT_POLLS.liveStart.max),
      Math.max(1, input.liveStartPollIntervalMs ?? DEFAULT_POLLS.liveStart.ms),
      (s) => s.isLive || s.isStopped, false, sessionOpts,
    );
    if (streamError !== undefined) throw streamError;
    if (!liveStatus.isLive) return { videoId, startedLive: false, finalStatus: liveStatus.broadcastStatus, autoEnded: false };
    if (input.durationSeconds !== undefined) {
      durationTimer = setTimeout(() => {
        autoEnded = true;
        autoEndTask = Promise.all([
          stopStream(handle).catch(() => undefined),
          endBroadcast(ctx, { videoId, ...(input.actorId !== undefined ? { actorId: input.actorId } : {}) }, options).catch(() => undefined),
        ]).then(() => undefined);
      }, Math.max(1, Math.round(input.durationSeconds * 1000)));
      durationTimer.unref?.();
    }
    const finalRes = await pollBroadcastWhile(
      ctx, videoId, Math.max(1, input.maxMonitorPolls ?? DEFAULT_POLLS.monitor.max),
      Math.max(1, input.monitorIntervalMs ?? DEFAULT_POLLS.monitor.ms),
      (s) => !s.isLive && s.broadcastStatus !== 'PRE_LIVE', true, sessionOpts,
    );
    if (streamError !== undefined) throw streamError;
    return { videoId, startedLive: true, finalStatus: finalRes.broadcastStatus, autoEnded };
  } catch (err) {
    if (streamError !== undefined) throw streamError;
    throw err;
  } finally {
    options?.signal?.removeEventListener('abort', forwardAbort);
    if (durationTimer !== undefined) clearTimeout(durationTimer);
    if (autoEndTask !== undefined) await autoEndTask;
    await stopStream(handle);
  }
}

/** Coordinates broadcast readiness, optional metadata/link setup, RTMP streaming, and cleanup. */
export async function startBroadcastSession(ctx: DomainContext, input: BroadcastSessionInput, options?: DomainCallOptions): Promise<BroadcastSessionResult> {
  const videoId = requirePositiveId(input.videoId, 'videoId');
  const inputPath = requireNonEmpty(input.inputPath, 'inputPath');
  const rtmpUrl = validateRtmpTarget(input.rtmpUrl);
  if (input.durationSeconds !== undefined && (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0)) {
    throw new MetaGraphError({ category: 'validation', message: 'durationSeconds must be positive', retryable: false });
  }
  await prepareSessionSetup(ctx, videoId, input, options);
  const handle = await startRtmpStream({
    inputPath, rtmpUrl,
    ...(ctx.logger !== undefined ? { logger: ctx.logger } : {}),
    ...(input.ffmpegFactory !== undefined ? { ffmpegFactory: input.ffmpegFactory } : {}),
    ...(input.loadPeers !== undefined ? { loadPeers: input.loadPeers } : {}),
  });
  return runMonitoredBroadcast(ctx, videoId, input, handle, options);
}
