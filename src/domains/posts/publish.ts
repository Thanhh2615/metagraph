import { randomUUID } from 'node:crypto';
import { MetaGraphError } from '../../core/protocol/errors.js';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import {
  readPath,
  requireNonEmpty,
  requirePositiveId,
  resolveOptionalActorId,
  toExecuteOptions,
  type DomainCallOptions,
  type DomainContext,
} from '../_shared/context.js';
import { extractFeedbackId } from '../_shared/feedback.js';
import { convertDigitsToKeycaps, createClientMutationId, formatCommentMessage, spinText, toRichTextBlocks } from '../_shared/text.js';
import { normalizeGroupIdentifier } from '../groups/info.js';
import type { MediaAttachment } from '../media/types.js';
import type {
  FormattedPostPayload,
  PostMessageInput,
  PublishBusinessPostInput,
  PublishGroupPostInput,
  PublishMarketplaceInput,
  PublishPersonalPostInput,
  PublishPostResult,
  PublishStoryInput,
  UpdateStoryPrivacyInput,
} from './types.js';

/** Formats plain or structured `PostMessageInput` using spintax, keycaps, mentions, and rich text blocks. */
export async function formatPostMessagePayload(input?: PostMessageInput): Promise<FormattedPostPayload> {
  if (input === undefined) return { text: '', ranges: [], composedTextJson: toRichTextBlocks('') };
  let processed = typeof input === 'string' ? input : input.text;
  if (typeof input !== 'string' && input.spin !== undefined && input.spin !== false) {
    processed = spinText(processed, input.spin === true ? undefined : input.spin);
  }
  if (typeof input !== 'string' && input.convertKeycaps === true) {
    processed = convertDigitsToKeycaps(processed);
  }
  const formatted = await formatCommentMessage(processed, typeof input === 'string' ? undefined : input.resolveMentionName);
  const ranges = typeof input !== 'string' && input.ranges !== undefined ? input.ranges : formatted.ranges;
  return { text: formatted.text, ranges, composedTextJson: toRichTextBlocks(formatted.text) };
}

/** Resolves explicit or active session actor ID cleanly. */
export function resolvePostActorId(ctx: DomainContext, callOpts?: DomainCallOptions, fallbackActorId?: string): string {
  return resolveOptionalActorId(ctx, callOpts, fallbackActorId ?? callOpts?.expectedActorId ?? callOpts?.actorId) ?? '';
}

function assertContentPresent(text: string, attachments?: readonly MediaAttachment[], extraId?: string): void {
  const hasMedia = (attachments?.length ?? 0) > 0 || (extraId !== undefined && extraId.trim().length > 0);
  if (text.trim().length === 0 && !hasMedia) {
    throw new MetaGraphError({ category: 'validation', message: 'Post requires either non-empty message text or media attachments' });
  }
}

function parseRichTextObject(jsonText: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(jsonText);
  return isRecord(parsed) ? parsed : { blocks: [''], block_types: [0], block_depths: [0], block_data: ['{}'], inline_styles: ['[]'], entities: ['[]'], entity_map: '{}' };
}

function enqueueNodeChildren(node: unknown, depth: number, queue: Array<{ readonly node: unknown; readonly depth: number }>): void {
  const children = Array.isArray(node) ? node : isRecord(node) ? Object.values(node) : [];
  for (const child of children) {
    if (isRecord(child) || Array.isArray(child)) queue.push({ node: child, depth: depth + 1 });
  }
}

function readTypedRecordId(node: unknown, targetTypeName: string): string | undefined {
  if (!isRecord(node) || readString(node, '__typename') !== targetTypeName) return undefined;
  const found = readString(node, 'id')?.trim();
  return found !== undefined && found.length > 0 ? found : undefined;
}

function findNestedTypeId(root: unknown, targetTypeName: string): string | undefined {
  const queue: Array<{ readonly node: unknown; readonly depth: number }> = [{ node: root, depth: 0 }];
  for (let visited = 0; queue.length > 0 && visited < 200; visited += 1) {
    const entry = queue.shift();
    if (entry === undefined || entry.depth > 10) continue;
    const found = readTypedRecordId(entry.node, targetTypeName);
    if (found !== undefined) return found;
    enqueueNodeChildren(entry.node, entry.depth, queue);
  }
  return undefined;
}

/** Extracts normalized IDs and feedback token from a publish mutation execution result. */
export function extractPublishPostResult(res: ExecutionResult<unknown>, actorId?: string, videoId?: string): PublishPostResult {
  const merged = res.raw.mergedData;
  const storyIdCandidate =
    readPath(merged, [
      'story_create.story_id', 'story_create.story.post_id', 'story_create.story.id',
      'business_story_create.story.post_id', 'business_story_create.story.id',
      'marketplace_listing_create.listing.product_item.id', 'marketplace_listing_create.listing.id',
    ]) ?? (isRecord(res.data) ? res.data['id'] : undefined);
  const postId = typeof storyIdCandidate === 'string' && storyIdCandidate.trim().length > 0 ? storyIdCandidate.trim() : undefined;
  const feedbackId = extractFeedbackId(res.raw);
  const pendingFlag = readPath(merged, ['story_create.is_pending_post', 'story_create.story.is_pending']) === true;
  return {
    ...(postId !== undefined ? { postId } : {}),
    ...(videoId !== undefined ? { videoId } : {}),
    ...(feedbackId !== undefined ? { feedbackId } : {}),
    ...(pendingFlag ? { pending: true } : {}),
    ...(actorId !== undefined && actorId.length > 0 ? { actorId } : {}),
    raw: res,
  };
}

/** Publishes a post to the active actor's personal timeline. */
export async function publishPersonalPost(ctx: DomainContext, input: PublishPersonalPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
  const msg = await formatPostMessagePayload(input.message);
  assertContentPresent(msg.text, input.attachments);
  const actorId = resolvePostActorId(ctx, callOpts);
  const sessionId = randomUUID();
  const res = await ctx.executor.execute(
    'posts.createPersonal',
    {
      input: {
        composer_entry_point: 'inline_composer', composer_source_surface: 'timeline', composer_type: 'feed',
        idempotence_token: `${sessionId}_FEED`, source: 'WEB', attachments: input.attachments ?? [],
        audience: { privacy: { allow: [], base_state: input.privacy ?? 'EVERYONE', deny: [], tag_expansion_state: 'UNSPECIFIED' } },
        message: { text: msg.text, ranges: msg.ranges }, with_tags_ids: input.tagFriendIds ?? [],
        ...(input.presetId !== undefined ? { text_format_preset_id: input.presetId } : {}),
        ...(input.placeId !== undefined ? { place_attachment_setting: 'SHOW_ATTACHMENT', explicit_place_id: input.placeId } : {}),
        logging: { composer_session_id: sessionId }, navigation_data: { timestamp: Date.now(), session_id: sessionId },
        actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
      feedLocation: 'TIMELINE', renderLocation: 'timeline', isTimeline: true,
    },
    toExecuteOptions(callOpts),
  );
  return extractPublishPostResult(res, actorId);
}

async function resolveGroupActorId(
  ctx: DomainContext,
  groupId: string,
  anonymous: boolean,
  anonymousActorId: string | undefined,
  callOpts?: DomainCallOptions,
): Promise<string> {
  if (!anonymous) return resolvePostActorId(ctx, callOpts);
  const explicit = anonymousActorId?.trim() ?? '';
  if (explicit.length > 0) return requirePositiveId(explicit, 'anonymousActorId');
  const dialogRes = await ctx.executor.execute('posts.groupAnonymousComposer', { groupID: groupId }, toExecuteOptions(callOpts));
  const discoveredAnonId = findNestedTypeId(dialogRes.raw.mergedData, 'GroupAnonAuthorProfile');
  if (discoveredAnonId === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'Anonymous group actor ID could not be resolved' });
  }
  return discoveredAnonId;
}

/** Publishes a post to a group (accepting numeric ID, slug, or group URL), optionally under an anonymous author. */
export async function publishGroupPost(ctx: DomainContext, input: PublishGroupPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
  const groupId = normalizeGroupIdentifier(input.groupId, 'groupId');
  const msg = await formatPostMessagePayload(input.message);
  assertContentPresent(msg.text, input.attachments);
  const anonymous = input.anonymous === true;
  const effectiveActorId = await resolveGroupActorId(ctx, groupId, anonymous, input.anonymousActorId, callOpts);
  const res = await ctx.executor.execute(
    anonymous ? 'posts.createGroupAnonymous' : 'posts.createGroup',
    {
      input: {
        composer_entry_point: 'group_inline_composer', composer_source_surface: 'group', composer_type: 'group',
        logging: { composer_session_id: randomUUID() }, source: 'WEB',
        message: { text: msg.text, ranges: msg.ranges }, composed_text: parseRichTextObject(msg.composedTextJson),
        with_tags_ids: (input.tagFriendIds?.length ?? 0) > 0 ? input.tagFriendIds : null,
        ...(input.presetId !== undefined ? { text_format_preset_id: input.presetId } : {}),
        ...(anonymous ? { ask_admin_to_post_for_user: { is_asking_admin_to_post: true } } : {}),
        ...((input.attachments?.length ?? 0) > 0 ? { attachments: input.attachments } : {}),
        audience: { to_id: groupId }, actor_id: effectiveActorId, client_mutation_id: createClientMutationId(),
      },
      feedLocation: 'GROUP', renderLocation: 'group', isGroup: true,
    },
    toExecuteOptions(callOpts),
  );
  return extractPublishPostResult(res, effectiveActorId);
}

/** Publishes or schedules a post (with attachments or video) on a business page. */
export async function publishBusinessPost(ctx: DomainContext, input: PublishBusinessPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
  const pageId = requirePositiveId(input.pageId, 'pageId');
  const msg = await formatPostMessagePayload(input.message);
  assertContentPresent(msg.text, input.attachments, input.videoId);
  if (input.scheduledPublishTime !== undefined && (!Number.isFinite(input.scheduledPublishTime) || input.scheduledPublishTime <= 0)) {
    throw new MetaGraphError({ category: 'validation', message: 'scheduledPublishTime must be a positive Unix timestamp' });
  }
  const isScheduled = input.scheduledPublishTime !== undefined;
  const hasVideo = input.videoId !== undefined && input.videoId.trim().length > 0;
  const opKey = isScheduled ? (hasVideo ? 'posts.scheduleVideoBusiness' : 'posts.scheduleBusiness') : 'posts.createBusiness';
  const attachments: MediaAttachment[] = hasVideo
    ? [{
        video: {
          id: input.videoId, should_skip_encoding: false, estimated_video_length_in_ms: 0,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.thumbnailFileId !== undefined ? { additional_video_metadata: { thumbnailFileID: input.thumbnailFileId } } : {}),
        },
      }]
    : [...(input.attachments ?? [])];
  const res = await ctx.executor.execute(
    opKey,
    {
      input: {
        client_mutation_id: createClientMutationId(),
        base: {
          actor_id: pageId, composer_entry_point: input.entryPoint ?? 'biz_web_content_manager',
          message: { text: msg.text, ranges: msg.ranges }, attachments, source: 'WEB',
          audiences: [{ business_presence: { business_presence_id: pageId } }],
          unpublished_content_data: isScheduled
            ? { scheduled_publish_time: Math.floor(input.scheduledPublishTime ?? 0), unpublished_content_type: 'SCHEDULED' }
            : null,
        },
        identities: [pageId], logging: { composer_session_id: randomUUID() },
      },
    },
    toExecuteOptions(callOpts),
  );
  return extractPublishPostResult(res, pageId, input.videoId);
}

/** Publishes an ephemeral story with text, media attachments, or call-to-action metadata. */
export async function publishStory(ctx: DomainContext, input: PublishStoryInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
  const msg = await formatPostMessagePayload(input.message);
  assertContentPresent(msg.text, input.attachments);
  const actorId = resolvePostActorId(ctx, callOpts);
  const res = await ctx.executor.execute(
    'posts.createStory',
    {
      input: {
        audiences: [{ stories: { self: { target_id: actorId } } }], audiences_is_complete: true,
        logging: { composer_session_id: randomUUID() }, source: 'WEB', actor_id: actorId, client_mutation_id: createClientMutationId(),
        ...(msg.text.length > 0 ? { message: { text: msg.text, ranges: msg.ranges } } : {}),
        ...(input.fontId !== undefined ? { text_format_metadata: { inspirations_custom_font_id: input.fontId } } : {}),
        ...(input.presetId !== undefined ? { text_format_preset_id: input.presetId } : {}),
        ...(input.attachments !== undefined ? { attachments: input.attachments } : {}),
        ...(input.callToAction !== undefined ? { call_to_action_data: input.callToAction } : {}),
      },
    },
    toExecuteOptions(callOpts),
  );
  return extractPublishPostResult(res, actorId);
}

/** Updates story audience privacy mode and/or custom allowed participant list. */
export async function updateStoryPrivacy(ctx: DomainContext, input: UpdateStoryPrivacyInput, callOpts?: DomainCallOptions): Promise<void> {
  const mode = input.audienceMode !== undefined ? requireNonEmpty(input.audienceMode, 'audienceMode') : undefined;
  const participantIds = input.customParticipantIds !== undefined
    ? input.customParticipantIds.map((id) => requirePositiveId(id, 'customParticipantId'))
    : undefined;
  const actorId = resolvePostActorId(ctx, callOpts);
  if (mode !== undefined) {
    await ctx.executor.execute('posts.setStoryAudienceMode', { input: { audience_mode: mode, actor_id: actorId, client_mutation_id: createClientMutationId() } }, toExecuteOptions(callOpts));
  }
  if (participantIds !== undefined) {
    await ctx.executor.execute('posts.setStoryCustomParticipants', { input: { custom_participants: participantIds, actor_id: actorId, client_mutation_id: createClientMutationId() } }, toExecuteOptions(callOpts));
  }
}

/** Resolves the marketplace ID corresponding to geographic coordinates. */
export async function resolveMarketplaceId(ctx: DomainContext, latitude: number, longitude: number, callOpts?: DomainCallOptions): Promise<string | undefined> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new MetaGraphError({ category: 'validation', message: 'latitude and longitude must be finite numbers' });
  }
  const res = await ctx.executor.execute(
    'misc.marketplaceLocation',
    { buyLocation: { latitude, longitude }, category_ranking_enabled: false, hide_l2_cats: true },
    toExecuteOptions(callOpts),
  );
  const direct = isRecord(res.data) ? readString(res.data, 'id') : undefined;
  if (direct !== undefined && direct.length > 0) return direct;
  const fallback = readPath(res.raw.mergedData, 'viewer.marketplace_settings.current_marketplace.id');
  return typeof fallback === 'string' && fallback.length > 0 ? fallback : undefined;
}

function buildMarketplaceCommonFields(input: PublishMarketplaceInput, price: number): Record<string, unknown> {
  const kind = input.kind ?? 'product';
  const base: Record<string, unknown> = {
    category_id: requireNonEmpty(input.categoryId, 'categoryId'),
    description: { text: requireNonEmpty(input.description, 'description') },
    item_price: { currency: input.currency ?? 'USD', price: String(price) },
    latitude: input.latitude, longitude: input.longitude,
    title: requireNonEmpty(input.title, 'title'), photo_ids: [...input.photoIds],
    source_type: 'composer_listing_type_selector', surface: 'composer', comments_disabled: kind !== 'product',
  };
  if (kind === 'product' && input.condition !== undefined) base['attribute_data_json'] = JSON.stringify({ condition: input.condition });
  if (kind === 'vehicle' && input.vehicle !== undefined) {
    base['serialized_verticals_data'] = JSON.stringify({
      type: 'autos', vehicleCategory: input.vehicle.category, make: input.vehicle.make,
      model: input.vehicle.model, year: input.vehicle.year, mileage: input.vehicle.mileage ?? '0',
    });
  }
  if (kind === 'property' && input.propertyMetadata !== undefined) base['serialized_verticals_data'] = JSON.stringify(input.propertyMetadata);
  return base;
}

/** Publishes a marketplace product, vehicle, or property listing. */
export async function publishMarketplaceListing(ctx: DomainContext, input: PublishMarketplaceInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
  const price = toFiniteNumber(input.price);
  if (price === undefined || price < 0) throw new MetaGraphError({ category: 'validation', message: 'Marketplace listing price must be a non-negative finite number' });
  if (input.photoIds.length === 0) throw new MetaGraphError({ category: 'validation', message: 'Marketplace listing requires at least one photoId' });
  const commonFields = buildMarketplaceCommonFields(input, price);
  const marketId = input.marketId?.trim() || (await resolveMarketplaceId(ctx, input.latitude, input.longitude, callOpts));
  if (marketId === undefined || marketId.length === 0) throw new MetaGraphError({ category: 'validation', message: 'Unable to resolve marketplace ID for coordinates' });
  const actorId = resolvePostActorId(ctx, callOpts);
  const res = await ctx.executor.execute(
    'misc.marketplaceCreateListing',
    { input: { client_mutation_id: createClientMutationId(), actor_id: actorId, audience: { marketplace: { marketplace_id: marketId } }, data: { common: commonFields } } },
    toExecuteOptions(callOpts),
  );
  return extractPublishPostResult(res, actorId);
}

/** Cross-posts an existing marketplace listing into one or more target groups. */
export async function crossPostMarketplaceListing(ctx: DomainContext, itemId: string, groupIds: readonly string[], callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
  const cleanItemId = requirePositiveId(itemId, 'itemId');
  const cleanGroupIds = groupIds.map((id) => requirePositiveId(id, 'groupId'));
  const actorId = resolvePostActorId(ctx, callOpts);
  return ctx.executor.execute(
    'misc.marketplaceCrossPostGroups',
    { input: { additional_target_ids: cleanGroupIds, item_id: cleanItemId, listing_email_id: null, actor_id: actorId, client_mutation_id: createClientMutationId() } },
    toExecuteOptions(callOpts),
  );
}
