import { MetaGraphError } from '../../core/protocol/errors.js';
import { isRecord, readString } from '../../core/utils/guard.js';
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
import { paginateCursor, type PaginateCursorResult } from '../_shared/pagination.js';
import type {
  FriendBirthdayEntry,
  FriendEntry,
  FriendRequestEntry,
  FriendsPaginationOptions,
  FriendSuggestionEntry,
  FriendSuggestionsOptions,
  ListBirthdaysOptions,
  ListFriendsOptions,
  SearchFriendsOptions,
} from './types.js';

const FRIEND_CONNECTION_PATHS = [
  'data.user.friends',
  'data.viewer.all_friends',
  'data.node.all_friends',
  'data.me.friends',
  'data.node.friends',
] as const;

/** Resolves explicit or active session actor ID for friend operations. */
export function resolveFriendsActorId(ctx: DomainContext, options?: DomainCallOptions): string {
  const candidate = options?.expectedActorId ?? options?.actorId ?? ctx.session?.getActiveActorId();
  if (candidate !== undefined && candidate.trim().length > 0) return candidate.trim();
  throw new MetaGraphError({
    category: 'validation',
    message: 'Active actorId is required for friend operations',
  });
}

function makePaginationArgs<T>(
  options: FriendsPaginationOptions | undefined,
  getId: (item: T) => string,
  fetchPage: (
    cursor: string | undefined,
  ) => Promise<{ readonly items: readonly T[]; readonly hasNextPage: boolean; readonly endCursor?: string }>,
) {
  return {
    getId,
    fetchPage,
    ...(options?.cursor !== undefined ? { initialCursor: options.cursor } : {}),
    ...(options?.maxPages !== undefined ? { maxPages: options.maxPages } : {}),
    ...(options?.maxItems !== undefined ? { maxItems: options.maxItems } : {}),
    ...(options?.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  };
}

function readNodeField(node: Record<string, unknown>, key: string): string | undefined {
  const val = readString(node, key)?.trim();
  return val !== undefined && val.length > 0 ? val : undefined;
}

function readSocialContextText(node: Record<string, unknown>): string | undefined {
  const ctx = node['social_context'];
  return isRecord(ctx) ? readNodeField(ctx, 'text') : undefined;
}

function mapFriendEntry(raw: unknown): FriendEntry | undefined {
  if (!isRecord(raw)) return undefined;
  const inner = isRecord(raw['node']) ? raw['node'] : raw;
  const id = readNodeField(inner, 'id');
  if (id === undefined) return undefined;
  const url = readNodeField(inner, 'url') ?? readNodeField(inner, 'uri');
  const avatarUrl = isRecord(inner['profile_picture'])
    ? readNodeField(inner['profile_picture'], 'uri')
    : undefined;
  return {
    id,
    name: readString(inner, 'name') ?? '',
    ...(url !== undefined ? { url } : {}),
    ...(avatarUrl !== undefined ? { avatarUrl } : {}),
    raw: inner,
  };
}

function unwrapSearchPersonEdge(edge: unknown): FriendEntry | undefined {
  if (!isRecord(edge)) return undefined;
  const strategy = isRecord(edge['relay_rendering_strategy'])
    ? edge['relay_rendering_strategy']
    : isRecord(edge['rendering_strategy'])
      ? edge['rendering_strategy']
      : undefined;
  const viewModel = strategy !== undefined && isRecord(strategy['view_model']) ? strategy['view_model'] : undefined;
  const target = viewModel !== undefined && isRecord(viewModel['loggedProfile']) ? viewModel['loggedProfile'] : edge;
  return mapFriendEntry(target);
}

function extractSerpPeopleSlice(mergedData: unknown): ConnectionSlice<FriendEntry> {
  const conn = readPath({ data: mergedData }, ['data.serpResponse.results', 'data.search_results']);
  if (!isRecord(conn)) return { items: [], hasNextPage: false };
  const rawEdges = Array.isArray(conn['edges']) ? conn['edges'] : [];
  const items: FriendEntry[] = [];
  for (const edge of rawEdges) {
    const mapped = unwrapSearchPersonEdge(edge);
    if (mapped !== undefined) items.push(mapped);
  }
  const pageInfo = isRecord(conn['page_info']) ? conn['page_info'] : undefined;
  const rawCursor = pageInfo !== undefined ? readString(pageInfo, 'end_cursor') : undefined;
  const endCursor = rawCursor !== undefined && rawCursor.trim().length > 0 ? rawCursor.trim() : undefined;
  return {
    items,
    hasNextPage: pageInfo?.['has_next_page'] === true,
    ...(endCursor !== undefined ? { endCursor } : {}),
  };
}

/** Lists friends for the active actor or specified `targetUserId` using cursor pagination. */
export async function listFriends(
  ctx: DomainContext,
  options?: ListFriendsOptions,
): Promise<PaginateCursorResult<FriendEntry>> {
  const targetId =
    options?.targetUserId !== undefined
      ? requirePositiveId(options.targetUserId, 'targetUserId')
      : resolveFriendsActorId(ctx, options);
  const count = options?.pageSize ?? 50;

  return paginateCursor(
    makePaginationArgs(options, (item) => item.id, async (cursor) => {
      const res = await ctx.executor.execute<unknown>(
        'friends.listAll',
        { id: targetId, count, cursor: cursor ?? null, name: null, scale: 1 },
        toExecuteOptions(options),
      );
      return extractConnection({ data: res.raw.mergedData }, FRIEND_CONNECTION_PATHS, mapFriendEntry);
    }),
  );
}

/** Searches friends/people by keyword using bounded cursor pagination. */
export async function searchFriendsByName(
  ctx: DomainContext,
  query: string,
  options?: SearchFriendsOptions,
): Promise<PaginateCursorResult<FriendEntry>> {
  const cleanQuery = requireNonEmpty(query, 'query');
  const count = options?.count ?? 5;
  const filters = options?.filters ?? [];

  return paginateCursor(
    makePaginationArgs(options, (item) => item.id, async (cursor) => {
      const res = await ctx.executor.execute<unknown>(
        'friends.searchByName',
        {
          allow_streaming: false,
          args: {
            callsite: 'GLOBAL_SEARCH',
            config: {
              exact_match: false,
              high_confidence_config: null,
              intercept_config: null,
              sts_disambiguation: null,
              watch_config: null,
            },
            experience: {
              client_defined_experiences: ['ADS_PARALLEL_FETCH'],
              encoded_server_defined_params: null,
              item_id: null,
              type: 'PEOPLE_TAB',
            },
            filters,
            text: cleanQuery,
          },
          count,
          cursor: cursor ?? null,
          feedLocation: 'SEARCH',
          feedbackSource: 23,
          fetch_filters: true,
          focusCommentID: null,
          locale: null,
          privacySelectorRenderLocation: 'STREAM',
          renderLocation: 'search_results_page',
          scale: 1,
          stream_initial_count: 0,
          useDefaultActor: false,
        },
        toExecuteOptions(options),
      );
      return extractSerpPeopleSlice(res.raw.mergedData);
    }),
  );
}

/** Lists incoming pending friend requests using cursor pagination. */
export async function listPendingRequests(
  ctx: DomainContext,
  options?: FriendsPaginationOptions,
): Promise<PaginateCursorResult<FriendRequestEntry>> {
  return paginateCursor(
    makePaginationArgs(options, (item) => item.id, async (cursor) => {
      const res = await ctx.executor.execute<unknown>(
        'friends.listPending',
        { count: 10, cursor: cursor ?? null, scale: 1 },
        toExecuteOptions(options),
      );
      return extractConnection(
        { data: res.raw.mergedData },
        ['data.viewer.friending_possibilities', 'data.friending_possibilities'],
        (raw) => {
          const base = mapFriendEntry(raw);
          if (base === undefined || !isRecord(base.raw)) return undefined;
          const friendshipStatus = readNodeField(base.raw, 'friendship_status');
          const socialContext = readSocialContextText(base.raw);
          return {
            id: base.id,
            name: base.name,
            ...(base.url !== undefined ? { url: base.url } : {}),
            ...(friendshipStatus !== undefined ? { friendshipStatus } : {}),
            ...(socialContext !== undefined ? { socialContext } : {}),
            raw: base.raw,
          };
        },
      );
    }),
  );
}

/** Lists suggested friend candidates using cursor pagination. */
export async function listSuggestions(
  ctx: DomainContext,
  options?: FriendSuggestionsOptions,
): Promise<PaginateCursorResult<FriendSuggestionEntry>> {
  const count = options?.count ?? 10;
  const location = options?.location ?? 'FRIENDS_HOME_MAIN';

  return paginateCursor(
    makePaginationArgs(options, (item) => item.id, async (cursor) => {
      const res = await ctx.executor.execute<unknown>(
        'friends.listSuggestions',
        { count, cursor: cursor ?? null, scale: 1, location },
        toExecuteOptions(options),
      );
      return extractConnection(
        { data: res.raw.mergedData },
        ['data.viewer.people_you_may_know', 'data.people_you_may_know'],
        (raw) => {
          const base = mapFriendEntry(raw);
          if (base === undefined || !isRecord(base.raw)) return undefined;
          const socialContext = readSocialContextText(base.raw);
          return {
            id: base.id,
            name: base.name,
            ...(base.url !== undefined ? { url: base.url } : {}),
            ...(socialContext !== undefined ? { socialContext } : {}),
            raw: base.raw,
          };
        },
      );
    }),
  );
}

/** Lists friends whose birthday is today, deduplicated by user ID. */
export async function listBirthdaysToday(
  ctx: DomainContext,
  options?: ListBirthdaysOptions,
): Promise<FriendBirthdayEntry[]> {
  const res = await ctx.executor.execute<unknown>(
    'friends.listBirthdays',
    {
      offset_month: options?.offsetMonth ?? -1,
      scale: 1,
      stream_birthday_months: options?.streamBirthdayMonths ?? true,
    },
    toExecuteOptions(options),
  );
  const slice = extractConnection(
    { data: res.raw.mergedData },
    ['data.viewer.todays_birthdays', 'data.todays_birthdays'],
    (raw) => {
      const base = mapFriendEntry(raw);
      if (base === undefined || !isRecord(base.raw)) return undefined;
      const birthdayText = readNodeField(base.raw, 'birthday_text');
      return {
        id: base.id,
        name: base.name,
        ...(base.url !== undefined ? { url: base.url } : {}),
        ...(birthdayText !== undefined ? { birthdayText } : {}),
        raw: base.raw,
      };
    },
  );
  const unique = new Map<string, FriendBirthdayEntry>();
  for (const entry of slice.items) {
    if (!unique.has(entry.id)) unique.set(entry.id, entry);
  }
  return [...unique.values()];
}
