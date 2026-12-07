import { MetaGraphError } from '../../core/protocol/errors.js';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import {
  type ConnectionSlice,
  type DomainCallOptions,
  type DomainContext,
  extractConnection,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  toExecuteOptions,
} from '../_shared/context.js';
import { decodeFeedbackId, encodeFeedbackId, normalizeCommentIdentity } from '../_shared/feedback.js';
import { paginateCursor } from '../_shared/pagination.js';
import { createClientMutationId } from '../_shared/text.js';
import {
  type CanonicalReactionType,
  type InteractionTargetResolver,
  type ListReactionsInput,
  type ListReactionsResult,
  type ReactCommentInput,
  REACTION_TYPE_IDS,
  type ReactionResult,
  type ReactionType,
  type ReactorItem,
  type ReactPostInput,
  type ReactReelInput,
} from './types.js';

const REACTION_ALIAS_MAP: Readonly<Record<string, CanonicalReactionType>> = {
  sad: 'sorry',
  angry: 'anger',
  care: 'support',
};
const CANONICAL_REACTIONS: readonly CanonicalReactionType[] = [
  'like', 'love', 'wow', 'haha', 'sorry', 'anger', 'support',
];
const REACTOR_CONNECTION_PATHS = ['reactors', 'node.reactors'] as const;

function resolveActorId(ctx: DomainContext, options?: DomainCallOptions): string | undefined {
  const candidate = options?.actorId ?? options?.expectedActorId ?? ctx.session?.getActiveActorId();
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Resolves a reaction name, alias, or `'random'` into a canonical type and numeric ID. */
export function resolveCanonicalReaction(
  reaction: ReactionType | string,
  random: () => number = Math.random,
): { readonly type: CanonicalReactionType; readonly id: string } {
  const normalized = typeof reaction === 'string' ? reaction.trim().toLowerCase() : '';
  if (normalized === 'random') {
    const idx = Math.floor(Math.max(0, Math.min(0.999999, random())) * CANONICAL_REACTIONS.length);
    const picked = CANONICAL_REACTIONS[idx] ?? 'like';
    return { type: picked, id: REACTION_TYPE_IDS[picked] };
  }
  const canonical = REACTION_ALIAS_MAP[normalized] ?? normalized;
  for (const key of CANONICAL_REACTIONS) {
    if (key === canonical) return { type: key, id: REACTION_TYPE_IDS[key] };
  }
  throw new MetaGraphError({ category: 'validation', message: `Unsupported reaction type: '${reaction}'` });
}

function applyResolvedInteractionTarget(
  resolved: unknown,
  defaults: { readonly tracking: string | null; readonly encryptedTracking: string; readonly url: string },
): { readonly feedbackId: string; readonly tracking: string | null; readonly encryptedTracking: string; readonly url: string } | undefined {
  if (typeof resolved === 'string' && resolved.trim().length > 0) {
    return { feedbackId: encodeFeedbackId(resolved), ...defaults };
  }
  if (!isRecord(resolved)) return undefined;
  const rawFeedbackId = readString(resolved, 'feedbackId');
  if (rawFeedbackId === undefined || rawFeedbackId.trim().length === 0) return undefined;
  return {
    feedbackId: encodeFeedbackId(rawFeedbackId),
    tracking: typeof resolved['tracking'] === 'string' ? resolved['tracking'] : defaults.tracking,
    encryptedTracking: readString(resolved, 'encryptedTracking') ?? defaults.encryptedTracking,
    url: readString(resolved, 'url') ?? defaults.url,
  };
}

/** Resolves target feedback ID and optional tracking context from explicit IDs, tokens, or resolver callbacks. */
export async function resolveInteractionTarget(input: {
  readonly targetId: string;
  readonly explicitFeedbackId?: string;
  readonly groupId?: string;
  readonly isReel?: boolean;
  readonly tracking?: string | null;
  readonly encryptedTracking?: string;
  readonly url?: string;
  readonly resolveTarget?: InteractionTargetResolver;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly feedbackId: string;
  readonly tracking: string | null;
  readonly encryptedTracking: string;
  readonly url: string;
}> {
  const defaults = {
    tracking: input.tracking ?? null,
    encryptedTracking: input.encryptedTracking ?? '',
    url: input.url ?? '',
  };
  if (input.explicitFeedbackId !== undefined) {
    return { feedbackId: encodeFeedbackId(requireNonEmpty(input.explicitFeedbackId, 'feedbackId')), ...defaults };
  }
  const trimmed = requireNonEmpty(input.targetId, 'targetId');
  if (decodeFeedbackId(trimmed) !== undefined) {
    return { feedbackId: encodeFeedbackId(trimmed), ...defaults };
  }
  if (input.resolveTarget !== undefined) {
    const resolved = await input.resolveTarget(trimmed, {
      ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
      ...(input.isReel !== undefined ? { isReel: input.isReel } : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    const normalized = applyResolvedInteractionTarget(resolved, defaults);
    if (normalized !== undefined) return normalized;
  }
  return { feedbackId: encodeFeedbackId(trimmed), ...defaults };
}

function buildReactionResult(
  raw: ExecutionResult<unknown>,
  feedbackId: string,
  reaction: { readonly type: CanonicalReactionType; readonly id: string },
  clientMutationId: string,
): ReactionResult {
  const count = toFiniteNumber(readPath(raw.data, ['reaction_count.count', 'reactors.count']))
    ?? toFiniteNumber(readPath(raw.raw.mergedData, ['feedback_react.feedback.reaction_count.count', 'feedback_react.feedback.reactors.count']));
  return {
    feedbackId,
    reactionType: reaction.type,
    reactionId: reaction.id,
    clientMutationId,
    ...(count !== undefined ? { reactionCount: count } : {}),
    raw,
  };
}

async function dispatchFeedbackReact(
  ctx: DomainContext,
  params: {
    readonly opKey: 'interactions.reactFeedback' | 'interactions.reactReel';
    readonly feedbackId: string;
    readonly reaction: { readonly type: CanonicalReactionType; readonly id: string };
    readonly tracking: readonly (string | null)[];
    readonly originUri: string;
    readonly isReel?: boolean;
  },
  options?: DomainCallOptions,
): Promise<ReactionResult> {
  const clientMutationId = createClientMutationId();
  const actorId = resolveActorId(ctx, options);
  const variables = {
    scale: 1,
    useDefaultActor: false,
    input: {
      feedback_id: params.feedbackId,
      feedback_reaction_id: params.reaction.id,
      ...(params.isReel ? { reels_vdd_ui_interaction_source: 'REACT_BUTTON' } : { feedback_source: 'OBJECT', attribution_id_v2: '' }),
      is_tracking_encrypted: true,
      tracking: params.tracking,
      session_id: createClientMutationId(),
      downstream_share_session_id: createClientMutationId(),
      downstream_share_session_origin_uri: params.originUri,
      downstream_share_session_start_time: String(Date.now()),
      ...(actorId !== undefined ? { actor_id: actorId } : {}),
      client_mutation_id: clientMutationId,
    },
  };
  const raw = await ctx.executor.execute(params.opKey, variables, toExecuteOptions(options));
  return buildReactionResult(raw, params.feedbackId, params.reaction, clientMutationId);
}

/** Sends a reaction (`like`, `love`, `haha`, `wow`, `sorry`/`sad`, `anger`/`angry`, `support`/`care`, or `random`) on a post. */
export async function reactToPost(ctx: DomainContext, input: ReactPostInput, options?: DomainCallOptions): Promise<ReactionResult> {
  const reaction = resolveCanonicalReaction(input.reaction, input.random);
  const target = await resolveInteractionTarget({
    targetId: input.targetId,
    ...(input.feedbackId !== undefined ? { explicitFeedbackId: input.feedbackId } : {}),
    ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
    ...(input.tracking !== undefined ? { tracking: input.tracking } : {}),
    ...(input.encryptedTracking !== undefined ? { encryptedTracking: input.encryptedTracking } : {}),
    ...(input.originUrl !== undefined ? { url: input.originUrl } : {}),
    ...(input.resolveTarget !== undefined ? { resolveTarget: input.resolveTarget } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const trackingList = target.tracking !== null ? [target.tracking] : target.encryptedTracking.length > 0 ? [target.encryptedTracking] : [null];
  return dispatchFeedbackReact(
    ctx,
    { opKey: 'interactions.reactFeedback', feedbackId: target.feedbackId, reaction, tracking: trackingList, originUri: target.url.split('#')[0] ?? '' },
    options,
  );
}

/** Sends a reaction on a comment using normalized post/comment/permalink identities. */
export async function reactToComment(ctx: DomainContext, input: ReactCommentInput, options?: DomainCallOptions): Promise<ReactionResult> {
  const reaction = resolveCanonicalReaction(input.reaction, input.random);
  const identity = normalizeCommentIdentity(
    input.postId,
    input.commentId,
    input.allowedPermalinkHosts !== undefined ? { allowedHosts: input.allowedPermalinkHosts } : undefined,
  );
  const compositeTarget = identity.parentId.length > 0 ? `${identity.parentId}_${identity.commentId}` : identity.commentId;
  const target = await resolveInteractionTarget({
    targetId: compositeTarget,
    ...(input.feedbackId !== undefined ? { explicitFeedbackId: input.feedbackId } : {}),
    ...(input.originUrl !== undefined ? { url: input.originUrl } : identity.permalink !== undefined ? { url: identity.permalink } : {}),
    ...(input.resolveTarget !== undefined ? { resolveTarget: input.resolveTarget } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  return dispatchFeedbackReact(
    ctx,
    { opKey: 'interactions.reactFeedback', feedbackId: target.feedbackId, reaction, tracking: [null], originUri: target.url.split('#')[0] ?? '' },
    options,
  );
}

/** Sends a reaction on a reel with reel-specific tracking context. */
export async function reactToReel(ctx: DomainContext, input: ReactReelInput, options?: DomainCallOptions): Promise<ReactionResult> {
  const reaction = resolveCanonicalReaction(input.reaction, input.random);
  const reelId = input.feedbackId === undefined ? requirePositiveId(input.reelId, 'reelId') : requireNonEmpty(input.reelId, 'reelId');
  const target = await resolveInteractionTarget({
    targetId: reelId,
    isReel: true,
    ...(input.feedbackId !== undefined ? { explicitFeedbackId: input.feedbackId } : {}),
    ...(input.encryptedTracking !== undefined ? { encryptedTracking: input.encryptedTracking } : {}),
    ...(input.originUrl !== undefined ? { url: input.originUrl } : {}),
    ...(input.resolveTarget !== undefined ? { resolveTarget: input.resolveTarget } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const trackingList = target.encryptedTracking.length > 0 ? [target.encryptedTracking] : [null];
  return dispatchFeedbackReact(
    ctx,
    { opKey: 'interactions.reactReel', feedbackId: target.feedbackId, reaction, tracking: trackingList, originUri: target.url.split('#')[0] ?? '', isReel: true },
    options,
  );
}

function mapReactorNode(rawNode: unknown): ReactorItem | undefined {
  if (!isRecord(rawNode)) return undefined;
  const id = readString(rawNode, 'id')?.trim();
  if (id === undefined || id.length === 0) return undefined;
  const name = readString(rawNode, 'name');
  const url = readString(rawNode, 'url');
  const pic = readPath(rawNode, ['profile_picture.uri', 'profile_picture_depth_0.uri']);
  const profilePictureUrl = typeof pic === 'string' && pic.length > 0 ? pic : undefined;
  const reactionLabel = readPath(rawNode, ['feedback_reaction_info.localized_name', 'reaction_type']);
  const reactionType = typeof reactionLabel === 'string' && reactionLabel.length > 0 ? reactionLabel : undefined;
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(profilePictureUrl !== undefined ? { profilePictureUrl } : {}),
    ...(reactionType !== undefined ? { reactionType } : {}),
    raw: rawNode,
  };
}

function extractReactorsSlice(result: ExecutionResult<unknown>): ConnectionSlice<ReactorItem> {
  if (isRecord(result.data) && (Array.isArray(result.data['edges']) || Array.isArray(result.data['nodes']))) {
    return extractConnection({ root: result.data }, ['root'], mapReactorNode);
  }
  const fromData = extractConnection(result.data, REACTOR_CONNECTION_PATHS, mapReactorNode);
  if (fromData.items.length > 0 || fromData.hasNextPage || fromData.endCursor !== undefined) return fromData;
  return extractConnection(result.raw.mergedData, REACTOR_CONNECTION_PATHS, mapReactorNode);
}

/** Lists reactors for a post, reel, or feedback target using bounded cursor pagination. */
export async function listReactions(ctx: DomainContext, input: ListReactionsInput, options?: DomainCallOptions): Promise<ListReactionsResult> {
  const { feedbackId } = await resolveInteractionTarget({
    targetId: input.targetId,
    ...(input.feedbackId !== undefined ? { explicitFeedbackId: input.feedbackId } : {}),
    ...(input.resolveTarget !== undefined ? { resolveTarget: input.resolveTarget } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const reactionFilter = input.reactionType !== undefined ? resolveCanonicalReaction(input.reactionType).id : null;
  const executeOptions = toExecuteOptions(options);
  const pageResult = await paginateCursor<ReactorItem>({
    getId: (item) => item.id,
    ...(input.cursor !== undefined ? { initialCursor: input.cursor } : {}),
    ...(input.maxPages !== undefined ? { maxPages: input.maxPages } : {}),
    ...(input.maxItems !== undefined ? { maxItems: input.maxItems } : {}),
    ...(input.delayMs !== undefined ? { delayMs: input.delayMs } : {}),
    resetOnInvalidFirstCursor: input.resetOnInvalidFirstCursor ?? true,
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    fetchPage: async (cursor) => {
      const res = await ctx.executor.execute(
        'interactions.listReactions',
        { count: input.count ?? 10, cursor: cursor ?? null, feedbackTargetID: feedbackId, reactionID: reactionFilter, scale: 1, id: feedbackId },
        executeOptions,
      );
      return extractReactorsSlice(res);
    },
  });
  return { ...pageResult, feedbackId };
}
