import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../../core/protocol/wire-profile.js';
import type { PageDriver } from '../../core/transport/contracts.js';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import { type DomainCallOptions, type DomainContext, readPath, requirePositiveId, toExecuteOptions } from '../_shared/context.js';
import type {
  CheckpointCategory,
  CheckpointDetectionResult,
  CheckpointPatternRule,
  CheckLiveUidsOptions,
  LiveCheckResult,
  VerifyScrapingWarningResult,
} from './types.js';

const DEFAULT_CONCURRENCY = 10;
const MAX_CONCURRENCY = 50;
const SAFE_USER_ID_SELECTOR_PATTERN = /^[A-Za-z0-9._-]+$/;

/** Default URL substring rules mapping checkpoint URLs to neutral categories. */
export const DEFAULT_CHECKPOINT_RULES: readonly CheckpointPatternRule[] = [
  { patterns: ['/checkpoint/identity'], category: 'identity_lock' },
  { patterns: ['/checkpoint/appeal'], category: 'appeal_review' },
  { patterns: ['/x/checkpoint/', 'login_approval'], category: 'login_approval' },
  { patterns: ['/auth_platform/limbo', '/auth_platform/lrr_limbo'], category: 'unrecognized_device' },
  { patterns: ['/checkpoint/disabled'], category: 'disabled' },
  { patterns: ['/login/help.php', 'login_attempt', 'invalid_credentials'], category: 'invalid_credentials' },
  { patterns: ['/login/save-device/'], category: 'save_device' },
  { patterns: ['/two_factor/remember_browser'], category: 'remember_browser' },
  { patterns: ['/auth_platform/codesubmit', '/auth_platform/challengepicker'], category: 'verification_code' },
  { patterns: ['/two_step_verification/two_factor'], category: 'two_factor' },
  { patterns: ['/two_step_verification/authentication'], category: 'captcha_challenge' },
  { patterns: ['/scraping_warning'], category: 'scraping_warning' },
  { patterns: ['/privacy/consent', 'user_cookie_choice'], category: 'consent_required' },
  { patterns: ['/checkpoint/'], category: 'unknown_checkpoint' },
];

const DEFAULT_LOGGED_IN_SELECTORS: readonly string[] = [
  'div[aria-posinset]',
  'div[role="region"] a[role="link"] image',
];

function matchCheckpointRules(urlLower: string, rules: readonly CheckpointPatternRule[]): CheckpointCategory | undefined {
  for (const rule of rules) {
    if (rule.patterns.some((pat) => urlLower.includes(pat.toLowerCase()))) return rule.category;
  }
  return undefined;
}

/** Classifies a page URL into a neutral `CheckpointDetectionResult` using custom and default rules. */
export function detectCheckpointFromUrl(
  url: string,
  extraRules?: readonly CheckpointPatternRule[],
): CheckpointDetectionResult {
  const normalized = typeof url === 'string' ? url.trim() : '';
  if (normalized.length === 0) return { detected: false, category: 'none' };
  const lower = normalized.toLowerCase();
  const customMatch = extraRules !== undefined ? matchCheckpointRules(lower, extraRules) : undefined;
  const matched = customMatch ?? matchCheckpointRules(lower, DEFAULT_CHECKPOINT_RULES);
  if (matched === undefined || matched === 'none') {
    return { detected: false, category: 'none', url: normalized };
  }
  return { detected: true, category: matched, url: normalized };
}

/** Reads the active page URL via `PageDriver.url()` or an in-page fallback evaluation. */
export async function resolvePageUrl(page: PageDriver): Promise<string> {
  if (typeof page.url === 'function') {
    const resolved = await page.url();
    return typeof resolved === 'string' ? resolved : '';
  }
  const evaluated = await page.evaluate<unknown>('(function () { return typeof window !== "undefined" ? window.location.href : ""; })');
  return typeof evaluated === 'string' ? evaluated : '';
}

/** Inspects the current browser page URL for checkpoint or challenge gates. */
export async function inspectPageCheckpoint(
  page: PageDriver,
  extraRules?: readonly CheckpointPatternRule[],
): Promise<CheckpointDetectionResult> {
  const currentUrl = await resolvePageUrl(page);
  return detectCheckpointFromUrl(currentUrl, extraRules);
}

/** Options controlling `isSessionAuthenticated` verification. */
export interface SessionAuthCheckOptions {
  readonly profile?: WireProfile;
  readonly userId?: string;
  readonly selectors?: readonly string[];
  readonly timeoutMs?: number;
  readonly checkpointRules?: readonly CheckpointPatternRule[];
}

async function checkVisibleWithDriver(
  isVisible: NonNullable<PageDriver['isVisible']>,
  selectors: readonly string[],
  timeoutMs?: number,
): Promise<boolean> {
  const opts = timeoutMs !== undefined ? { timeoutMs } : undefined;
  for (const selector of selectors) {
    if (await isVisible(selector, opts)) return true;
  }
  return false;
}

async function isAnySelectorVisible(
  page: PageDriver,
  selectors: readonly string[],
  timeoutMs?: number,
): Promise<boolean> {
  if (selectors.length === 0) return true;
  if (typeof page.isVisible === 'function') {
    return checkVisibleWithDriver(page.isVisible.bind(page), selectors, timeoutMs);
  }
  const result = await page.evaluate<unknown, readonly [readonly string[]]>(
    '(function (sels) { return sels.some(function (s) { return typeof document !== "undefined" && document.querySelector(s) !== null; }); })',
    [selectors],
  );
  return result === true;
}

/** Verifies session cookies, absence of checkpoint URLs, and optional DOM markers for authenticated state. */
export async function isSessionAuthenticated(
  page: PageDriver,
  options?: SessionAuthCheckOptions,
): Promise<boolean> {
  const profile = options?.profile ?? DEFAULT_WIRE_PROFILE;
  const cookies = await page.cookies();
  const userCookie = cookies.find((cookie) => cookie.name === profile.cookies.userId && cookie.value.trim().length > 0);
  if (userCookie === undefined) return false;
  if (options?.userId !== undefined && userCookie.value.trim() !== options.userId.trim()) return false;

  const checkpoint = await inspectPageCheckpoint(page, options?.checkpointRules);
  if (checkpoint.detected) return false;

  const safeUserId = options?.userId?.trim();
  const selectors = options?.selectors ?? [
    ...DEFAULT_LOGGED_IN_SELECTORS,
    ...(safeUserId !== undefined && SAFE_USER_ID_SELECTOR_PATTERN.test(safeUserId)
      ? [`a[role="link"][href*="${safeUserId}"]`]
      : []),
  ];
  return isAnySelectorVisible(page, selectors, options?.timeoutMs);
}

/** Clears an account scraping warning prompt via `auth.clearScrapingWarning`. */
export async function verifyScrapingWarning(
  ctx: DomainContext,
  options?: DomainCallOptions,
): Promise<VerifyScrapingWarningResult> {
  const res = await ctx.executor.execute<unknown>(
    'auth.clearScrapingWarning',
    { server_timestamps: true },
    toExecuteOptions(options),
  );
  const direct = isRecord(res.data) && res.data['success'] === true;
  const nested = readPath(res.raw.mergedData, ['scraping_warning_clear.success', 'scraping_warning_clear.cleared']) === true;
  return { cleared: direct || nested, raw: res.data };
}

function parseJsonBodySafe(body: unknown): unknown {
  if (typeof body !== 'string') return body;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function isLivePicturePayload(body: unknown): boolean {
  const parsed = parseJsonBodySafe(body);
  if (!isRecord(parsed)) return false;
  const data = isRecord(parsed['data']) ? parsed['data'] : parsed;
  const height = toFiniteNumber(data['height']);
  const width = toFiniteNumber(data['width']);
  return height !== undefined && height > 0 && width !== undefined && width > 0;
}

function buildLiveCheckUrl(uid: string, profile: WireProfile, pathTemplate?: string): string {
  const path = (pathTemplate ?? '/{uid}/picture').replace('{uid}', encodeURIComponent(uid));
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${profile.origins.graph}${normalizedPath}`;
}

/** Probes whether a single user ID resolves a live profile picture payload over HTTP. */
export async function checkLiveUid(
  ctx: DomainContext,
  uid: string,
  options?: CheckLiveUidsOptions,
): Promise<LiveCheckResult> {
  if (ctx.http === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'HttpTransport is required for checkLiveUid' });
  }
  const cleanUid = requirePositiveId(uid, 'uid');
  const profile = options?.profile ?? ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const url = buildLiveCheckUrl(cleanUid, profile, options?.pathTemplate);
  try {
    const raw = await ctx.http.requestRaw({
      method: 'GET',
      url,
      params: { redirect: 'false', height: 200, width: 200 },
      responseType: 'json',
      retryTransient: true,
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });
    const live = raw.status >= 200 && raw.status < 300 && isLivePicturePayload(raw.body);
    return { uid: cleanUid, live, status: raw.status };
  } catch (error: unknown) {
    if (error instanceof MetaGraphError && error.category === 'aborted') throw error;
    return {
      uid: cleanUid,
      live: false,
      reason: error instanceof Error ? error.message : 'Live check failed',
    };
  }
}

function normalizeConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_CONCURRENCY;
  return Math.min(MAX_CONCURRENCY, Math.max(1, Math.floor(value)));
}

/** Checks liveness for a batch of UIDs with bounded concurrency while preserving input order. */
export async function checkLiveUids(
  ctx: DomainContext,
  uids: readonly string[],
  options?: CheckLiveUidsOptions,
): Promise<LiveCheckResult[]> {
  if (ctx.http === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'HttpTransport is required for checkLiveUids' });
  }
  if (options?.signal?.aborted) {
    throw new MetaGraphError({ category: 'aborted', message: 'Batch live UID check aborted' });
  }
  if (uids.length === 0) return [];
  const results = new Array<LiveCheckResult>(uids.length);
  const workerCount = Math.min(normalizeConcurrency(options?.concurrency), uids.length);
  let nextIndex = 0;

  const runWorker = async (): Promise<void> => {
    while (nextIndex < uids.length) {
      const idx = nextIndex;
      nextIndex += 1;
      const target = uids[idx];
      if (target === undefined) continue;
      results[idx] = await checkLiveUid(ctx, target, options);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/** Reads an own string property safely from `unknown` record values. */
export function readDetailErrorContext(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  return readString(error, 'encrypted_context');
}
