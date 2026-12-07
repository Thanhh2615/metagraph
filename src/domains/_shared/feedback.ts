import { MetaGraphError } from '../../core/protocol/errors.js';
import { isForbiddenKey, isRecord, readString } from '../../core/utils/guard.js';
import { requirePositiveId } from './context.js';

const FEEDBACK_RAW_PATTERN = /^feedback:([\w:-]+)$/;
const PREFIXED_ID_PATTERN = /^(?:comment|feedback):/;
const COMPOSITE_ID_PATTERN = /^([1-9]\d*)_([1-9]\d*)$/;
const POSITIVE_ID_PATTERN = /^[1-9]\d*$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const DEFAULT_PARENT_QUERY_KEYS = ['story_id', 'post_id', 'v', 'id'] as const;

/** Normalized post + comment identity resolved from raw IDs or permalink URLs. */
export interface CommentIdentity {
  readonly parentId: string;
  readonly commentId: string;
  readonly reply: boolean;
  readonly permalink?: string;
}

/** Optional host and query-key rules for `normalizeCommentIdentity`. */
export interface NormalizeCommentOptions {
  readonly allowedHosts?: readonly string[];
  readonly parentQueryKeys?: readonly string[];
}

function decodeBase64Utf8(raw: string): string | undefined {
  return BASE64_PATTERN.test(raw) && raw.length % 4 === 0 ? Buffer.from(raw, 'base64').toString('utf8') : undefined;
}
function validationError(message: string): MetaGraphError { return new MetaGraphError({ category: 'validation', message }); }

/** Encodes a post/comment target ID as a base64 `feedback:<id>` token idempotently. */
export function encodeFeedbackId(target: string): string {
  const trimmed = typeof target === 'string' ? target.trim() : '';
  if (trimmed.length === 0) return '';
  if (FEEDBACK_RAW_PATTERN.test(trimmed)) return Buffer.from(trimmed, 'utf8').toString('base64');
  const decoded = decodeBase64Utf8(trimmed);
  if (decoded !== undefined && FEEDBACK_RAW_PATTERN.test(decoded)) return trimmed;
  return Buffer.from(`feedback:${trimmed}`, 'utf8').toString('base64');
}
/** Decodes a raw or base64 `feedback:<id>` token into the underlying target ID. */
export function decodeFeedbackId(encoded: string): string | undefined {
  const trimmed = typeof encoded === 'string' ? encoded.trim() : '';
  if (trimmed.length === 0) return undefined;
  const direct = FEEDBACK_RAW_PATTERN.exec(trimmed);
  if (direct?.[1] !== undefined) return direct[1];
  const decoded = decodeBase64Utf8(trimmed);
  return decoded !== undefined ? FEEDBACK_RAW_PATTERN.exec(decoded)?.[1] : undefined;
}
function readValidFeedbackToken(candidate: unknown): string | undefined {
  if (!isRecord(candidate)) return undefined;
  const typename = readString(candidate, '__typename');
  if (typename !== undefined && typename !== 'Feedback') return undefined;
  const rawId = readString(candidate, 'id')?.trim();
  if (rawId === undefined || rawId.length === 0) return undefined;
  const decoded = decodeFeedbackId(rawId);
  if (decoded !== undefined) return encodeFeedbackId(decoded);
  return typename === 'Feedback' ? encodeFeedbackId(rawId) : undefined;
}
function enqueueObjectChildren(value: unknown, depth: number, queue: Array<{ readonly node: unknown; readonly depth: number }>): void {
  const children = Array.isArray(value)
    ? value
    : isRecord(value)
      ? Object.entries(value).filter(([k, c]) => !isForbiddenKey(k) && (isRecord(c) || Array.isArray(c))).map(([, c]) => c)
      : [];
  for (const child of children) queue.push({ node: child, depth: depth + 1 });
}
/** Extracts and normalizes a `feedback:<id>` base64 token from frames or parsed wire responses. */
export function extractFeedbackId(input: unknown): string | undefined {
  const roots = isRecord(input) && Array.isArray(input['frames'])
    ? [...input['frames'], ...(input['mergedData'] !== undefined ? [input['mergedData']] : [])]
    : Array.isArray(input) ? input : [input];
  const queue = roots.map((node) => ({ node, depth: 0 }));
  for (let visited = 0; queue.length > 0 && visited < 400; visited += 1) {
    const entry = queue.shift();
    if (entry === undefined || entry.depth > 10) continue;
    const found = readValidFeedbackToken(entry.node);
    if (found !== undefined) return found;
    enqueueObjectChildren(entry.node, entry.depth, queue);
  }
  return undefined;
}
/** Encodes a `S:_I<actorId>:VK:<postId>` approval target ID in base64. */
export function encodeApprovalTargetId(actorId: string, postId: string): string {
  return Buffer.from(`S:_I${requirePositiveId(actorId, 'actorId')}:VK:${requirePositiveId(postId, 'postId')}`, 'utf8').toString('base64');
}

function unwrapCommentToken(token: string): { readonly parentId?: string; readonly commentId?: string } {
  let raw = token.trim();
  if (raw.length === 0) return {};
  if (!PREFIXED_ID_PATTERN.test(raw) && !POSITIVE_ID_PATTERN.test(raw) && !COMPOSITE_ID_PATTERN.test(raw)) {
    const decoded = decodeBase64Utf8(raw);
    if (decoded !== undefined && PREFIXED_ID_PATTERN.test(decoded)) raw = decoded;
  }
  raw = raw.replace(PREFIXED_ID_PATTERN, '');
  const composite = COMPOSITE_ID_PATTERN.exec(raw);
  if (composite?.[1] !== undefined && composite[2] !== undefined) return { parentId: composite[1], commentId: composite[2] };
  return POSITIVE_ID_PATTERN.test(raw) ? { commentId: raw } : {};
}
function collectPermalinkParents(parsed: URL, parentQueryKeys: readonly string[]): Set<string> {
  const parents = new Set<string>();
  for (const key of parentQueryKeys) {
    const val = parsed.searchParams.get(key);
    if (val !== null && POSITIVE_ID_PATTERN.test(val)) parents.add(val);
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  const markerIdx = segments.findIndex((seg) => seg === 'posts' || seg === 'permalink');
  const markerId = markerIdx >= 0 ? segments[markerIdx + 1] : segments.length === 1 ? segments[0] : undefined;
  if (markerId !== undefined && POSITIVE_ID_PATTERN.test(markerId)) parents.add(markerId);
  return parents;
}
interface ParsedRoleInput { readonly commentId?: string; readonly parentId?: string; readonly reply: boolean; readonly permalink?: string; }
function parsePermalinkRole(url: URL, role: 'post' | 'comment', options?: NormalizeCommentOptions): ParsedRoleInput {
  const replyRaw = url.searchParams.get('reply_comment_id');
  const primaryRaw = replyRaw ?? url.searchParams.get('comment_id');
  const parents = collectPermalinkParents(url, [...DEFAULT_PARENT_QUERY_KEYS, ...(options?.parentQueryKeys ?? [])]);
  if (primaryRaw === null) {
    if (role !== 'post' || parents.size !== 1) throw validationError(role === 'post' ? 'Invalid post permalink' : 'Invalid comment permalink');
    return { parentId: [...parents][0] ?? '', reply: false, permalink: url.href };
  }
  const token = unwrapCommentToken(primaryRaw);
  if (token.commentId === undefined) throw validationError('Invalid comment permalink');
  if (token.parentId !== undefined) parents.add(token.parentId);
  if (parents.size > 1) throw validationError('Comment permalink parent mismatch');
  const parentId = [...parents][0];
  return { commentId: token.commentId, ...(parentId !== undefined ? { parentId } : {}), reply: replyRaw !== null, permalink: url.href };
}

function parseRoleInput(rawValue: string, role: 'post' | 'comment', options?: NormalizeCommentOptions): ParsedRoleInput {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) return { reply: false };
  if (!/^https?:\/\//i.test(trimmed)) {
    const parsed = unwrapCommentToken(trimmed);
    if (parsed.commentId === undefined) throw validationError(role === 'post' ? 'Invalid post ID' : 'Invalid comment ID');
    if (role === 'post' && parsed.parentId === undefined) return { parentId: parsed.commentId, reply: false };
    return { ...parsed, reply: false };
  }
  let url: URL;
  try { url = new URL(trimmed); } catch { throw validationError('Invalid comment permalink'); }
  const allowedHosts = options?.allowedHosts?.map((h) => h.toLowerCase());
  if (url.protocol !== 'https:' || (allowedHosts !== undefined && !allowedHosts.includes(url.hostname.toLowerCase()))) {
    throw validationError('Invalid comment permalink');
  }
  return parsePermalinkRole(url, role, options);
}

/** Normalizes raw IDs, base64 composite tokens, and permalinks into a verified `CommentIdentity`. */
export function normalizeCommentIdentity(postIdOrUrl: string, commentIdOrUrl: string, options?: NormalizeCommentOptions): CommentIdentity {
  const commentTrimmed = typeof commentIdOrUrl === 'string' ? commentIdOrUrl.trim() : '';
  if (commentTrimmed.length === 0) throw validationError('Comment ID is required');
  const comment = parseRoleInput(commentTrimmed, 'comment', options);
  const post = parseRoleInput(typeof postIdOrUrl === 'string' ? postIdOrUrl : '', 'post', options);
  if (post.permalink !== undefined && post.commentId !== undefined && post.commentId !== comment.commentId) {
    throw validationError('Comment permalinks disagree');
  }
  const parents = new Set<string>([comment.parentId, post.parentId].filter((v): v is string => v !== undefined));
  if (parents.size > 1) throw validationError('Comment parent does not match post ID');
  const permalink = comment.permalink ?? post.permalink;
  return { parentId: [...parents][0] ?? '', commentId: comment.commentId ?? '', reply: comment.reply || post.reply, ...(permalink !== undefined ? { permalink } : {}) };
}
