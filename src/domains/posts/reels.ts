import { randomUUID } from 'node:crypto';
import { MetaGraphError } from '../../core/protocol/errors.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  readPath,
  requirePositiveId,
  toExecuteOptions,
  type DomainCallOptions,
  type DomainContext,
} from '../_shared/context.js';
import { extractFeedbackId } from '../_shared/feedback.js';
import { createClientMutationId } from '../_shared/text.js';
import type { MediaAttachment } from '../media/types.js';
import { extractPublishPostResult, formatPostMessagePayload, resolvePostActorId } from './publish.js';
import type { PublishPostResult, PublishReelInput, ReelInfo } from './types.js';

function resolveReelAttachments(input: PublishReelInput): readonly MediaAttachment[] {
  if (input.attachments !== undefined && input.attachments.length > 0) return input.attachments;
  if (input.videoId !== undefined && input.videoId.trim().length > 0) {
    return [{ video: { id: input.videoId.trim(), notify_when_processed: true } }];
  }
  throw new MetaGraphError({ category: 'validation', message: 'Reel publish requires videoId or media attachments' });
}

function buildAffiliateBlock(input: PublishReelInput): Record<string, unknown> | undefined {
  if (input.affiliate === undefined) return undefined;
  return {
    affiliate_links: [
      {
        url: input.affiliate.url,
        ...(input.affiliate.customTitle !== undefined ? { custom_title: input.affiliate.customTitle } : {}),
      },
    ],
    enable_paid_partnership_label: input.affiliate.enablePaidPartnershipLabel ?? false,
  };
}

function assertValidScheduledTime(scheduledPublishTime: number | undefined): boolean {
  if (scheduledPublishTime === undefined) return false;
  if (!Number.isFinite(scheduledPublishTime) || scheduledPublishTime <= 0) {
    throw new MetaGraphError({ category: 'validation', message: 'scheduledPublishTime must be a positive Unix timestamp' });
  }
  return true;
}

/** Publishes a short-form reel post with optional affiliate link or scheduled publish time. */
export async function publishReel(
  ctx: DomainContext,
  input: PublishReelInput,
  callOpts?: DomainCallOptions,
): Promise<PublishPostResult> {
  const isScheduled = assertValidScheduledTime(input.scheduledPublishTime);
  const attachments = resolveReelAttachments(input);
  const msg = await formatPostMessagePayload(input.caption);
  const actorId = resolvePostActorId(ctx, callOpts, input.actorId);
  const sessionId = randomUUID();
  const affiliateLinks = buildAffiliateBlock(input);
  const res = await ctx.executor.execute(
    'posts.publishReel',
    {
      input: {
        composer_entry_point: 'reel_composer_feed_sprout',
        composer_source_surface: 'short_form_video',
        composer_type: 'feed',
        idempotence_token: `${sessionId}_FEED`,
        source: 'WEB',
        attachments,
        message: { text: msg.text, ranges: msg.ranges },
        audience: { privacy: { allow: [], base_state: input.privacy ?? 'EVERYONE', deny: [], tag_expansion_state: 'UNSPECIFIED' } },
        with_tags_ids: (input.tagFriendIds?.length ?? 0) > 0 ? input.tagFriendIds : null,
        ...(isScheduled
          ? { unpublished_content_data: { scheduled_publish_time: Math.floor(input.scheduledPublishTime ?? 0), unpublished_content_type: 'SCHEDULED' } }
          : {}),
        ...(affiliateLinks !== undefined ? { affiliate_links: affiliateLinks } : {}),
        logging: { composer_session_id: sessionId },
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
      feedLocation: 'NEWSFEED',
      renderLocation: 'homepage_stream',
      isFeed: true,
    },
    toExecuteOptions(callOpts),
  );
  return extractPublishPostResult(res, actorId, input.videoId);
}

/** Publishes or schedules a reel on a business page using `posts.publishReelBusiness`. */
export async function publishBusinessReel(
  ctx: DomainContext,
  input: PublishReelInput & { readonly pageId: string },
  callOpts?: DomainCallOptions,
): Promise<PublishPostResult> {
  const pageId = requirePositiveId(input.pageId, 'pageId');
  const videoId = requirePositiveId(input.videoId ?? '', 'videoId');
  const isScheduled = assertValidScheduledTime(input.scheduledPublishTime);
  const msg = await formatPostMessagePayload(input.caption);
  const res = await ctx.executor.execute(
    'posts.publishReelBusiness',
    {
      input: {
        client_mutation_id: createClientMutationId(),
        actor_id: pageId,
        video_id: videoId,
        metadata: {
          caption: msg.text,
          enable_remix: true,
          is_draft: false,
          is_scheduled: isScheduled,
          scheduled_publish_time: isScheduled ? Math.floor(input.scheduledPublishTime ?? 0) : null,
        },
        ...(input.thumbnailFileId !== undefined ? { video_thumbnail_file_id: input.thumbnailFileId } : {}),
        ...(input.placements !== undefined ? { placements: [...input.placements] } : {}),
        client_info: {
          entry_point: 'biz_web_content_manager_calendar_view',
          feature: 'CS_REEL_COMPOSER',
          product: 'BUSINESS_SUITE',
          client_session_id: randomUUID(),
        },
      },
    },
    toExecuteOptions(callOpts),
  );
  const publishedVideoId =
    readPath(res.raw.mergedData, ['cpx_reel_publish.published_video_id', 'reel_publish.published_video_id']) ?? videoId;
  const resolvedVideoId = typeof publishedVideoId === 'string' && publishedVideoId.length > 0 ? publishedVideoId : videoId;
  return extractPublishPostResult(res, pageId, resolvedVideoId);
}

function readEntityId(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const raw = value['id'];
  if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim();
  return typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : undefined;
}

function extractReadyCandidate(record: Record<string, unknown>, targetVideoId: string): Omit<ReelInfo, 'videoId' | 'raw'> | undefined {
  const idStr = readEntityId(record);
  if (idStr !== undefined && /^\d+$/.test(idStr) && idStr !== targetVideoId) return undefined;
  const story = isRecord(record['creation_story']) ? record['creation_story'] : undefined;
  const hasFeedback = readEntityId(record['feedback']) !== undefined || readEntityId(story?.['feedback']) !== undefined;
  const playableUrl = readString(record, 'playable_url')?.trim();
  const ownerId = readEntityId(record['owner']);
  if (!hasFeedback && !playableUrl && ownerId === undefined) return undefined;
  const firstActor = Array.isArray(story?.['actors']) ? readEntityId(story['actors'][0]) : undefined;
  const actorId = firstActor ?? ownerId;
  return {
    ready: true,
    ...(actorId !== undefined ? { actorId } : {}),
    ...(playableUrl !== undefined && playableUrl.length > 0 ? { playableUrl } : {}),
  };
}

function enqueueRecordChildren(record: object, depth: number, visited: Set<object>, queue: Array<{ readonly value: unknown; readonly depth: number }>): void {
  if (depth >= 8) return;
  const children = Array.isArray(record) ? record : Object.values(record);
  for (const child of children) {
    if (typeof child === 'object' && child !== null && !visited.has(child)) {
      queue.push({ value: child, depth: depth + 1 });
    }
  }
}

/** Fetches reel metadata and inspects nested video/creation_story nodes for readiness. */
export async function getReelInfo(
  ctx: DomainContext,
  videoId: string,
  options?: { readonly pageId?: string },
  callOpts?: DomainCallOptions,
): Promise<ReelInfo> {
  const cleanVideoId = requirePositiveId(videoId, 'videoId');
  const pageId = options?.pageId?.trim() ?? '';
  const res = await ctx.executor.execute(
    'posts.getReelInfo',
    {
      count: 1,
      initial_node_id: cleanVideoId,
      page_id: pageId,
      root_video_id: cleanVideoId,
      scale: 1,
      shouldShowReelsForPage: pageId.length > 0,
      useDefaultActor: false,
    },
    toExecuteOptions(callOpts),
  );
  const feedbackId = extractFeedbackId(res.raw);
  const queue: Array<{ readonly value: unknown; readonly depth: number }> = [{ value: res.raw.mergedData, depth: 0 }];
  const visited = new Set<object>();
  for (let scanned = 0; queue.length > 0 && scanned < 200; scanned += 1) {
    const entry = queue.shift();
    if (entry === undefined || typeof entry.value !== 'object' || entry.value === null || visited.has(entry.value)) continue;
    visited.add(entry.value);
    const match = isRecord(entry.value) ? extractReadyCandidate(entry.value, cleanVideoId) : undefined;
    if (match !== undefined) {
      return { videoId: cleanVideoId, ...match, ...(feedbackId !== undefined ? { feedbackId } : {}), raw: res.data ?? res.raw.mergedData };
    }
    enqueueRecordChildren(entry.value, entry.depth, visited, queue);
  }
  return { videoId: cleanVideoId, ready: false, ...(feedbackId !== undefined ? { feedbackId } : {}), raw: res.data ?? res.raw.mergedData };
}
