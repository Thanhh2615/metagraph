import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import type {
  AccountQualityStatus,
  AccountQualitySummary,
  BusinessAccountSummary,
  BusinessAssetPage,
  UserPagePermissionEntry,
} from './types.js';

const MAX_SCAN_DEPTH = 12;
const MAX_SCANNED_PATHS = 1000;
const APPEAL_WINDOW_DAYS = 180;
const DAY_MS = 86_400_000;
const MIN_REASONABLE_EPOCH_SEC = 1_400_000_000;
const MAX_REASONABLE_EPOCH_SEC = 4_100_000_000;

interface ScalarEntry {
  readonly path: string;
  readonly value: string | number | boolean;
}

interface ScanOutcome {
  readonly entries: readonly ScalarEntry[];
  readonly truncated: boolean;
}

interface QueueFrame {
  readonly node: unknown;
  readonly path: string;
  readonly depth: number;
}

const PERMANENT_PATTERNS = [
  /permanently\s+(?:restricted|disabled)/i,
  /cannot\s+request\s+another\s+review/i,
  /no\s+longer\s+eligible\s+for\s+review/i,
  /final\s+decision/i,
];

const APPEALABLE_PATTERNS = [
  /request\s+(?:a\s+)?review/i,
  /disagree\s+with\s+(?:the\s+)?decision/i,
  /confirm\s+(?:your\s+)?identity/i,
  /upload\s+(?:your\s+)?id/i,
  /under\s+review/i,
  /appeal/i,
];

const RESTRICTED_PATTERNS = [
  /advertising[_\s]+access[_\s]+restricted/i,
  /restricted/i,
  /disabled/i,
  /suspended/i,
  /policy[_\s]+issue/i,
  /blocked/i,
];

const ACTIVE_PATTERNS = [
  /no\s+(?:advertising\s+)?issues/i,
  /no\s+restrictions/i,
  /good\s+standing/i,
  /^active$/i,
];

function enqueueChildren(
  queue: QueueFrame[],
  seen: WeakSet<object>,
  frame: QueueFrame,
): void {
  if (frame.node === null || typeof frame.node !== 'object' || frame.depth >= MAX_SCAN_DEPTH) return;
  if (seen.has(frame.node)) return;
  seen.add(frame.node);

  if (Array.isArray(frame.node)) {
    for (let i = 0; i < frame.node.length; i += 1) {
      queue.push({ node: frame.node[i], path: `${frame.path}[${i}]`, depth: frame.depth + 1 });
    }
    return;
  }
  if (!isRecord(frame.node)) return;
  for (const [key, val] of Object.entries(frame.node)) {
    const nextPath = frame.path.length > 0 ? `${frame.path}.${key}` : key;
    queue.push({ node: val, path: nextPath, depth: frame.depth + 1 });
  }
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function scanBoundedScalars(root: unknown): ScanOutcome {
  if (root === null || root === undefined) return { entries: [], truncated: false };
  const entries: ScalarEntry[] = [];
  const seen = new WeakSet<object>();
  const queue: QueueFrame[] = [{ node: root, path: '', depth: 0 }];
  let truncated = false;

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (!isScalar(current.node)) {
      enqueueChildren(queue, seen, current);
      continue;
    }
    if (entries.length >= MAX_SCANNED_PATHS) {
      truncated = true;
      break;
    }
    entries.push({ path: current.path, value: current.node });
  }
  if (queue.length > 0) truncated = true;
  return { entries, truncated };
}

function normalizeEpochMs(raw: number): number | undefined {
  if (!Number.isFinite(raw)) return undefined;
  const asMs = raw < 1e12 ? raw * 1000 : raw;
  const asSec = asMs / 1000;
  return asSec >= MIN_REASONABLE_EPOCH_SEC && asSec <= MAX_REASONABLE_EPOCH_SEC ? Math.round(asMs) : undefined;
}

function extractTimestamps(entries: readonly ScalarEntry[]): {
  readonly deadlineMs?: number;
  readonly restrictedAtMs?: number;
} {
  let deadlineMs: number | undefined;
  let restrictedAtMs: number | undefined;
  for (const entry of entries) {
    if (typeof entry.value !== 'number') continue;
    const ms = normalizeEpochMs(entry.value);
    if (ms === undefined) continue;
    if (/deadline|expir/i.test(entry.path)) deadlineMs ??= ms;
    else if (/restrict|disabl|decision|created|event|time|date/i.test(entry.path)) restrictedAtMs ??= ms;
  }
  return {
    ...(deadlineMs !== undefined ? { deadlineMs } : {}),
    ...(restrictedAtMs !== undefined ? { restrictedAtMs } : {}),
  };
}

function matchesAny(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

type SignalKind = 'permanent' | 'appealable' | 'restricted' | 'active' | 'none';

function evaluateScalarSignal(entry: ScalarEntry): {
  readonly kind: SignalKind;
  readonly signal?: string;
  readonly issueCount?: number;
} {
  if (typeof entry.value === 'boolean') {
    return entry.value && /restrict|disabl|has_issue/i.test(entry.path)
      ? { kind: 'restricted', signal: `${entry.path}=true` }
      : { kind: 'none' };
  }
  if (typeof entry.value === 'number') {
    const count = /issue_count/i.test(entry.path) && entry.value > 0 ? Math.floor(entry.value) : undefined;
    return count !== undefined ? { kind: 'none', issueCount: count } : { kind: 'none' };
  }
  const text = entry.value.trim();
  if (text.length === 0) return { kind: 'none' };
  if (matchesAny(text, PERMANENT_PATTERNS)) return { kind: 'permanent', signal: text };
  if (matchesAny(text, APPEALABLE_PATTERNS)) return { kind: 'appealable', signal: text };
  if (matchesAny(text, RESTRICTED_PATTERNS)) return { kind: 'restricted', signal: text };
  if (matchesAny(text, ACTIVE_PATTERNS)) return { kind: 'active', signal: text };
  return { kind: 'none' };
}

function classifySignals(entries: readonly ScalarEntry[]): {
  readonly status: AccountQualityStatus;
  readonly signals: readonly string[];
  readonly issueCount: number;
} {
  const signals: string[] = [];
  const counts = new Set<SignalKind>();
  let issueCount = 0;

  for (const entry of entries) {
    const outcome = evaluateScalarSignal(entry);
    if (outcome.issueCount !== undefined) issueCount = Math.max(issueCount, outcome.issueCount);
    if (outcome.signal !== undefined) signals.push(outcome.signal);
    if (outcome.kind !== 'none') counts.add(outcome.kind);
  }

  const status: AccountQualityStatus = counts.has('permanent')
    ? 'permanently_disabled'
    : counts.has('appealable')
      ? 'restricted_appealable'
      : counts.has('restricted')
        ? 'restricted_limited'
        : counts.has('active')
          ? 'active'
          : 'unknown';
  if (issueCount === 0 && (counts.has('permanent') || counts.has('appealable') || counts.has('restricted'))) {
    issueCount = 1;
  }
  return { status, signals, issueCount };
}

/** Summarizes Business Account Quality state and calculates the 180-day appeal deadline countdown. */
export function summarizeAccountQuality(
  payload: unknown,
  nowMs: number = Date.now(),
  businessId?: string,
): AccountQualitySummary {
  const scan = scanBoundedScalars(payload);
  const { status, signals, issueCount } = classifySignals(scan.entries);
  const { deadlineMs, restrictedAtMs } = extractTimestamps(scan.entries);
  const isRestricted = status !== 'active' && status !== 'unknown';
  const effectiveRestrictedAtMs = isRestricted ? restrictedAtMs : undefined;
  const resolvedDeadlineMs =
    deadlineMs ?? (effectiveRestrictedAtMs !== undefined ? effectiveRestrictedAtMs + APPEAL_WINDOW_DAYS * DAY_MS : undefined);
  const appealDaysRemaining =
    resolvedDeadlineMs !== undefined ? Math.max(0, Math.ceil((resolvedDeadlineMs - nowMs) / DAY_MS)) : undefined;
  const appealExpired = resolvedDeadlineMs !== undefined ? resolvedDeadlineMs <= nowMs : undefined;

  return {
    status,
    ...(businessId !== undefined ? { businessId } : {}),
    ...(effectiveRestrictedAtMs !== undefined
      ? { restrictedAtMs: effectiveRestrictedAtMs, restrictedAtIso: new Date(effectiveRestrictedAtMs).toISOString() }
      : {}),
    ...(resolvedDeadlineMs !== undefined
      ? {
          appealDeadlineMs: resolvedDeadlineMs,
          appealDeadlineIso: new Date(resolvedDeadlineMs).toISOString(),
        }
      : {}),
    ...(appealDaysRemaining !== undefined ? { appealDaysRemaining } : {}),
    ...(appealExpired !== undefined ? { appealExpired } : {}),
    issueCount,
    signals,
    scannedCount: scan.entries.length,
    truncated: scan.truncated,
    raw: payload,
  };
}

/** Parses a JSON object string safely, returning `undefined` on syntax errors or non-objects. */
export function parseJsonRecord(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Maps a raw Business Manager account payload into a normalized summary record. */
export function mapBusinessSummary(raw: unknown, fallbackId = ''): BusinessAccountSummary | undefined {
  if (!isRecord(raw)) return undefined;
  const id = readString(raw, 'id') ?? fallbackId;
  if (id.length === 0) return undefined;
  const primary = isRecord(raw['primary_page']) ? raw['primary_page'] : undefined;
  const primaryPageId = primary !== undefined ? readString(primary, 'id') : undefined;
  const primaryPageName = primary !== undefined ? readString(primary, 'name') : undefined;
  const managed = isRecord(raw['if_viewer_can_manage_business_info']) ? raw['if_viewer_can_manage_business_info'] : undefined;
  const verStatus = managed !== undefined ? readString(managed, 'business_verification_status') : readString(raw, 'verification_status');
  const twoFactor = readString(raw, 'two_factor_type');
  const userCount = toFiniteNumber(raw['num_business_user']);
  const adLimit = toFiniteNumber(raw['ad_account_creation_limit']);
  const createdTime = readString(raw, 'created_time');
  return {
    id,
    name: readString(raw, 'name') ?? '',
    ...(verStatus !== undefined ? { verificationStatus: verStatus } : {}),
    ...(twoFactor !== undefined ? { twoFactorType: twoFactor } : {}),
    ...(primaryPageId !== undefined ? { primaryPageId } : {}),
    ...(primaryPageName !== undefined ? { primaryPageName } : {}),
    ...(userCount !== undefined ? { businessUserCount: userCount } : {}),
    ...(adLimit !== undefined ? { adAccountCreationLimit: adLimit } : {}),
    ...(createdTime !== undefined ? { createdTime } : {}),
    raw,
  };
}

/** Maps a raw Business Manager owned/disabled page asset into `BusinessAssetPage`. */
export function mapAssetPage(raw: unknown): BusinessAssetPage | undefined {
  if (!isRecord(raw)) return undefined;
  const id = readString(raw, 'id');
  if (id === undefined) return undefined;
  const name = readString(raw, 'name');
  const pic = isRecord(raw['picture']) && isRecord(raw['picture']['data']) ? readString(raw['picture']['data'], 'url') : undefined;
  const accessStatus = readString(raw, 'access_status');
  const tasks = Array.isArray(raw['permitted_tasks']) ? raw['permitted_tasks'].filter((t): t is string => typeof t === 'string') : undefined;
  return {
    id, ...(name !== undefined ? { name } : {}), ...(pic !== undefined ? { pictureUrl: pic } : {}),
    ...(accessStatus !== undefined ? { accessStatus } : {}), ...(tasks !== undefined ? { tasks } : {}), raw,
  };
}

/** Maps a raw `me/accounts` entry into `UserPagePermissionEntry`. */
export function mapUserPagePermission(raw: unknown): UserPagePermissionEntry | undefined {
  if (!isRecord(raw)) return undefined;
  const id = readString(raw, 'id');
  if (id === undefined) return undefined;
  const name = readString(raw, 'name');
  const category = readString(raw, 'category');
  const tasks = Array.isArray(raw['tasks']) ? raw['tasks'].filter((t): t is string => typeof t === 'string') : [];
  return { id, ...(name !== undefined ? { name } : {}), tasks, ...(category !== undefined ? { category } : {}), raw };
}
