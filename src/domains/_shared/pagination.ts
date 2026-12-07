import { MetaGraphError } from '../../core/protocol/errors.js';
import { sleepAbortable } from './context.js';

const DEFAULT_MAX_PAGES = 100;

/** Single cursor-paginated response page consumed by `paginateCursor`. */
export interface CursorPageResult<T> {
  readonly items: readonly T[];
  readonly hasNextPage: boolean;
  readonly endCursor?: string;
}

/** Configuration for bounded, deduplicated cursor pagination. */
export interface PaginateCursorOptions<T> {
  readonly fetchPage: (cursor: string | undefined, pageIndex: number) => Promise<CursorPageResult<T>>;
  readonly getId: (item: T) => string;
  readonly initialCursor?: string;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly delayMs?: number;
  readonly resetOnInvalidFirstCursor?: boolean;
  readonly signal?: AbortSignal;
}

/** Result summary produced by `paginateCursor`. */
export interface PaginateCursorResult<T> {
  readonly items: T[];
  readonly pagesFetched: number;
  readonly hasMore: boolean;
  readonly nextCursor?: string;
}

function normalizeCursor(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeMaxPages(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_PAGES;
  return Math.max(0, Math.floor(value));
}

function normalizeMaxItems(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.floor(value);
}

function normalizeDelayMs(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

function appendUniqueItems<T>(
  seen: Map<string, T>,
  items: readonly T[],
  getId: (item: T) => string,
  maxItems: number | undefined,
): boolean {
  let truncated = false;
  for (const item of items) {
    const id = getId(item);
    if (seen.has(id)) continue;
    if (maxItems !== undefined && seen.size >= maxItems) {
      truncated = true;
      break;
    }
    seen.set(id, item);
  }
  return truncated;
}

async function fetchPageWithFirstCursorReset<T>(
  options: PaginateCursorOptions<T>,
  cursor: string | undefined,
  pageIndex: number,
): Promise<{ readonly page: CursorPageResult<T>; readonly activeCursor: string | undefined }> {
  try {
    return { page: await options.fetchPage(cursor, pageIndex), activeCursor: cursor };
  } catch (error: unknown) {
    const canReset =
      pageIndex === 0 &&
      cursor !== undefined &&
      options.resetOnInvalidFirstCursor === true &&
      error instanceof MetaGraphError &&
      error.category === 'invalid_cursor';
    if (!canReset) throw error;
    return { page: await options.fetchPage(undefined, 0), activeCursor: undefined };
  }
}

async function sleepPaginationDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  try {
    await sleepAbortable(delayMs, signal);
  } catch (cause: unknown) {
    if (cause instanceof MetaGraphError) throw cause;
    if (signal?.aborted) throw new MetaGraphError({ category: 'aborted', message: 'Pagination aborted', cause });
    throw cause;
  }
}

/** Executes bounded cursor pagination with Map deduplication, cycle guards, and abort support. */
export async function paginateCursor<T>(
  options: PaginateCursorOptions<T>,
): Promise<PaginateCursorResult<T>> {
  const maxPages = normalizeMaxPages(options.maxPages);
  const maxItems = normalizeMaxItems(options.maxItems);
  const delayMs = normalizeDelayMs(options.delayMs);
  let cursor = normalizeCursor(options.initialCursor);
  if (maxPages === 0) {
    return { items: [], pagesFetched: 0, hasMore: false, ...(cursor !== undefined ? { nextCursor: cursor } : {}) };
  }

  const seen = new Map<string, T>();
  const visitedCursors = new Set<string>();
  let pagesFetched = 0;

  while (pagesFetched < maxPages) {
    if (options.signal?.aborted) throw new MetaGraphError({ category: 'aborted', message: 'Pagination aborted' });
    if (pagesFetched > 0 && delayMs > 0) await sleepPaginationDelay(delayMs, options.signal);
    if (cursor !== undefined) visitedCursors.add(cursor);

    const { page, activeCursor } = await fetchPageWithFirstCursorReset(options, cursor, pagesFetched);
    pagesFetched += 1;

    const truncated = appendUniqueItems(seen, page.items, options.getId, maxItems);
    const nextCursor = normalizeCursor(page.endCursor);
    const cursorAdvanced = nextCursor !== undefined && nextCursor !== activeCursor && !visitedCursors.has(nextCursor);
    const hitItemLimit = maxItems !== undefined && seen.size >= maxItems;

    if (hitItemLimit || truncated) {
      const moreRemaining = truncated || (page.hasNextPage && cursorAdvanced);
      return {
        items: [...seen.values()],
        pagesFetched,
        hasMore: moreRemaining,
        ...(moreRemaining && nextCursor !== undefined ? { nextCursor } : {}),
      };
    }

    if (!page.hasNextPage || !cursorAdvanced) {
      return { items: [...seen.values()], pagesFetched, hasMore: false };
    }
    cursor = nextCursor;
  }

  return {
    items: [...seen.values()],
    pagesFetched,
    hasMore: cursor !== undefined,
    ...(cursor !== undefined ? { nextCursor: cursor } : {}),
  };
}
