import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../../core/protocol/wire-profile.js';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import {
  type ConnectionSlice,
  type DomainCallOptions,
  type DomainContext,
  extractConnection,
  readPath,
  requireNonEmpty,
  toExecuteOptions,
} from '../_shared/context.js';
import { decodeFeedbackId, encodeFeedbackId, extractFeedbackId } from '../_shared/feedback.js';
import { paginateCursor } from '../_shared/pagination.js';
import type {
  CommentAuthor,
  CommentFeedbackTarget,
  CommentItem,
  FeedbackTargetResolver,
  ListCommentsInput,
  ListCommentsResult,
} from './types.js';

const COMPOSITE_POST_PATTERN = /^[1-9]\d*_([1-9]\d*)$/;
const COMMENT_CONNECTION_PATHS = [
  'comment_rendering_instance_for_feed_location.comments',
  'comments',
  'node.comment_rendering_instance_for_feed_location.comments',
  'node.comments',
] as const;

export interface ResolvedTargetMeta {
  readonly feedbackId: string;
  readonly groupId?: string;
  readonly isReel: boolean;
  readonly tracking: string | null;
  readonly encryptedTracking: string;
  readonly url: string;
}

function toTargetMeta(
  feedbackId: string,
  base: { readonly groupId?: string; readonly isReel: boolean; readonly tracking?: string | null; readonly encryptedTracking?: string; readonly url?: string },
): ResolvedTargetMeta {
  return {
    feedbackId,
    ...(base.groupId !== undefined ? { groupId: base.groupId } : {}),
    isReel: base.isReel,
    tracking: base.tracking ?? null,
    encryptedTracking: base.encryptedTracking ?? '',
    url: base.url ?? '',
  };
}

function fromResolverOutput(
  resolved: CommentFeedbackTarget | string | undefined,
  base: { readonly groupId?: string; readonly isReel: boolean; readonly tracking?: string | null; readonly encryptedTracking?: string; readonly url?: string },
): ResolvedTargetMeta | undefined {
  if (typeof resolved === 'string') {
    const encoded = encodeFeedbackId(resolved);
    return encoded.length > 0 ? toTargetMeta(encoded, base) : undefined;
  }
  if (resolved === undefined) return undefined;
  const encoded = encodeFeedbackId(resolved.feedbackId);
  if (encoded.length === 0) return undefined;
  const groupId = resolved.groupId ?? base.groupId;
  return toTargetMeta(encoded, {
    ...(groupId !== undefined ? { groupId } : {}),
    isReel: resolved.isReel ?? base.isReel,
    tracking: resolved.tracking ?? base.tracking ?? null,
    encryptedTracking: resolved.encryptedTracking ?? base.encryptedTracking ?? '',
    url: resolved.url ?? base.url ?? '',
  });
}

/**
 * Checks whether `currentUrl` already points to the target comment permalink or query parameters
 * under trusted hosts (defaults to `profile.origins.web` hostname) to skip redundant page navigation.
 */
export function isCurrentCommentTargetUrl(
  currentUrl: string | undefined | null,
  identity: { readonly parentId: string; readonly commentId: string; readonly permalink?: string },
  options?: { readonly allowedHosts?: readonly string[]; readonly profile?: WireProfile },
): boolean {
  if (typeof currentUrl !== 'string' || currentUrl.trim().length === 0) return false;
  try {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'https:') return false;
    const defaultHost = new URL((options?.profile ?? DEFAULT_WIRE_PROFILE).origins.web).hostname.toLowerCase();
    const allowedHosts = new Set(
      (options?.allowedHosts !== undefined && options.allowedHosts.length > 0
        ? options.allowedHosts
        : [defaultHost]
      ).map((host) => host.trim().toLowerCase()),
    );
    if (!allowedHosts.has(parsed.hostname.toLowerCase())) return false;
    const stripSlash = (value: string): string => value.replace(/\/+$/, '') || '/';
    if (identity.permalink !== undefined && identity.permalink.length > 0) {
      const target = new URL(identity.permalink);
      return (
        parsed.origin === target.origin &&
        stripSlash(parsed.pathname) === stripSlash(target.pathname) &&
        parsed.search === target.search
      );
    }
    const matchedComment =
      parsed.searchParams.get('comment_id') === identity.commentId ||
      parsed.searchParams.get('reply_comment_id') === identity.commentId;
    if (!matchedComment) return false;
    if (identity.parentId.length === 0) return true;
    const segments = parsed.pathname.split('/').filter(Boolean);
    return (
      segments.includes(identity.parentId) ||
      ['story_id', 'post_id', 'item_id', 'v', 'id'].some((key) => parsed.searchParams.get(key) === identity.parentId)
    );
  } catch {
    return false;
  }
}

/** Resolves a post ID, feedback token, or optional callback result into normalized feedback target metadata. */
export async function resolveCommentTarget(input: {
  readonly postId: string;
  readonly explicitFeedbackId?: string;
  readonly groupId?: string;
  readonly isReel?: boolean;
  readonly tracking?: string | null;
  readonly encryptedTracking?: string;
  readonly url?: string;
  readonly resolveTarget?: FeedbackTargetResolver;
  readonly signal?: AbortSignal;
}): Promise<ResolvedTargetMeta> {
  const base = {
    ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
    isReel: input.isReel === true,
    ...(input.tracking !== undefined ? { tracking: input.tracking } : {}),
    ...(input.encryptedTracking !== undefined ? { encryptedTracking: input.encryptedTracking } : {}),
    ...(input.url !== undefined ? { url: input.url } : {}),
  };
  if (input.explicitFeedbackId !== undefined) {
    const feedbackId = encodeFeedbackId(requireNonEmpty(input.explicitFeedbackId, 'feedbackId'));
    if (feedbackId.length === 0) throw new MetaGraphError({ category: 'validation', message: 'feedbackId must not be empty' });
    return toTargetMeta(feedbackId, base);
  }
  const trimmed = requireNonEmpty(input.postId, 'postId');
  if (decodeFeedbackId(trimmed) !== undefined) return toTargetMeta(encodeFeedbackId(trimmed), base);
  if (input.resolveTarget !== undefined) {
    const resolved = await input.resolveTarget(trimmed, {
      ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
      isReel: base.isReel,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
    const normalized = fromResolverOutput(resolved, base);
    if (normalized !== undefined) return normalized;
  }
  const composite = COMPOSITE_POST_PATTERN.exec(trimmed);
  return toTargetMeta(encodeFeedbackId(composite?.[1] ?? trimmed), base);
}

function mapCommentAuthor(rawAuthor: unknown): CommentAuthor | undefined {
  if (!isRecord(rawAuthor)) return undefined;
  const id = readString(rawAuthor, 'id')?.trim();
  if (id === undefined || id.length === 0) return undefined;
  const name = readString(rawAuthor, 'name');
  const url = readString(rawAuthor, 'url');
  const rawAvatar = readPath(rawAuthor, ['profile_picture_depth_0.uri', 'profile_picture.uri']);
  const avatarUrl = typeof rawAvatar === 'string' && rawAvatar.length > 0 ? rawAvatar : undefined;
  const isVerified = typeof rawAuthor['is_verified'] === 'boolean' ? rawAuthor['is_verified'] : undefined;
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(avatarUrl !== undefined ? { avatarUrl } : {}),
    ...(isVerified !== undefined ? { isVerified } : {}),
  };
}

function mapCommentNode(rawNode: unknown): CommentItem | undefined {
  if (!isRecord(rawNode)) return undefined;
  const id = readString(rawNode, 'id')?.trim();
  const legacyId = readString(rawNode, 'legacy_token')?.trim() ?? readString(rawNode, 'legacy_id')?.trim();
  const effectiveId = id && id.length > 0 ? id : legacyId;
  if (effectiveId === undefined || effectiveId.length === 0) return undefined;
  const rawText = readPath(rawNode, ['body.text', 'preferred_body.text', 'text']);
  const author = mapCommentAuthor(rawNode['author'] ?? rawNode['user']);
  const createdTime = toFiniteNumber(rawNode['created_time']);
  const depth = toFiniteNumber(rawNode['depth']);
  const feedbackId = isRecord(rawNode['feedback']) ? extractFeedbackId(rawNode['feedback']) : undefined;
  return {
    id: effectiveId,
    ...(legacyId !== undefined && legacyId.length > 0 ? { legacyId } : {}),
    text: typeof rawText === 'string' ? rawText : '',
    ...(author !== undefined ? { author } : {}),
    ...(createdTime !== undefined ? { createdTime } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(feedbackId !== undefined ? { feedbackId } : {}),
    raw: rawNode,
  };
}

function extractCommentSlice(result: ExecutionResult<unknown>): ConnectionSlice<CommentItem> {
  if (isRecord(result.data) && (Array.isArray(result.data['edges']) || Array.isArray(result.data['nodes']))) {
    return extractConnection({ root: result.data }, ['root'], mapCommentNode);
  }
  const fromData = extractConnection(result.data, COMMENT_CONNECTION_PATHS, mapCommentNode);
  if (fromData.items.length > 0 || fromData.hasNextPage || fromData.endCursor !== undefined) return fromData;
  return extractConnection(result.raw.mergedData, COMMENT_CONNECTION_PATHS, mapCommentNode);
}

/** Lists comments on a post, reel, or feedback node using bounded cursor pagination and deduplication. */
export async function listComments(
  ctx: DomainContext,
  input: ListCommentsInput,
  options?: DomainCallOptions,
): Promise<ListCommentsResult> {
  const { feedbackId } = await resolveCommentTarget({
    postId: input.postId,
    ...(input.feedbackId !== undefined ? { explicitFeedbackId: input.feedbackId } : {}),
    ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
    ...(input.resolveTarget !== undefined ? { resolveTarget: input.resolveTarget } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const executeOptions = toExecuteOptions(options);
  const pageResult = await paginateCursor<CommentItem>({
    getId: (item) => item.legacyId ?? item.id,
    ...(input.cursor !== undefined ? { initialCursor: input.cursor } : {}),
    ...(input.maxPages !== undefined ? { maxPages: input.maxPages } : {}),
    ...(input.maxItems !== undefined ? { maxItems: input.maxItems } : {}),
    ...(input.delayMs !== undefined ? { delayMs: input.delayMs } : {}),
    resetOnInvalidFirstCursor: input.resetOnInvalidFirstCursor ?? true,
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    fetchPage: async (cursor, pageIndex) => {
      const useRoot = pageIndex === 0 && cursor === undefined && input.useRootOnFirstPage === true;
      const baseVars: Record<string, unknown> = {
        id: feedbackId,
        ...(input.intentToken !== undefined ? { commentsIntentToken: input.intentToken } : {}),
        ...(input.feedLocation !== undefined ? { feedLocation: input.feedLocation } : {}),
        ...(input.focusCommentId !== undefined ? { focusCommentID: input.focusCommentId } : {}),
      };
      const vars = useRoot ? baseVars : { ...baseVars, commentsAfterCursor: cursor ?? null };
      const res = await ctx.executor.execute(useRoot ? 'comments.listRoot' : 'comments.list', vars, executeOptions);
      return extractCommentSlice(res);
    },
  });
  return { ...pageResult, feedbackId };
}
