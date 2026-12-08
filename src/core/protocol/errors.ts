import { isRecord, readString, toFiniteNumber } from '../utils/guard.js';
import { DEFAULT_WIRE_PROFILE } from './wire-profile.js';

/** Normalized error classification categories across transport, protocol, and upstream layers. */
export type MetaGraphErrorCategory =
  | 'stale_operation'
  | 'schema_drift'
  | 'auth'
  | 'checkpoint'
  | 'rate_limit'
  | 'permission'
  | 'invalid_cursor'
  | 'network'
  | 'parse'
  | 'validation'
  | 'aborted'
  | 'upstream';

/** Construction options for `MetaGraphError`. */
export interface MetaGraphErrorOptions {
  readonly category: MetaGraphErrorCategory;
  readonly message: string;
  readonly code?: number;
  readonly subcode?: number;
  readonly httpStatus?: number;
  readonly traceId?: string;
  readonly operationKey?: string;
  readonly retryable?: boolean;
  readonly preExecution?: boolean;
  readonly details?: string;
  readonly cause?: unknown;
}

/** Normalized error entry parsed from an upstream GraphQL frame. */
export interface RawGraphError {
  readonly message: string;
  readonly code?: number;
  readonly subcode?: number;
  readonly type?: string;
  readonly traceId?: string;
  readonly description?: string;
  readonly summary?: string;
}

/** Structured SDK error carrying classification, upstream codes, and retry/pre-execution hints. */
export class MetaGraphError extends Error {
  readonly category: MetaGraphErrorCategory;
  readonly code?: number;
  readonly subcode?: number;
  readonly httpStatus?: number;
  readonly traceId?: string;
  readonly operationKey?: string;
  readonly retryable: boolean;
  readonly preExecution: boolean;
  readonly details?: string;

  constructor(options: MetaGraphErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'MetaGraphError';
    this.category = options.category;
    this.retryable = options.retryable ?? false;
    this.preExecution = options.preExecution ?? false;
    if (options.code !== undefined) this.code = options.code;
    if (options.subcode !== undefined) this.subcode = options.subcode;
    if (options.httpStatus !== undefined) this.httpStatus = options.httpStatus;
    if (options.traceId !== undefined) this.traceId = options.traceId;
    if (options.operationKey !== undefined) this.operationKey = options.operationKey;
    if (options.details !== undefined) this.details = options.details;
  }
}

const HTML_ENTITY_MAP: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#039;': "'",
  '&#x27;': "'",
  '&nbsp;': ' ',
};

const CHECKPOINT_PATTERN =
  /checkpoint|reauth|two[._ -]?factor|login[._ -]?required|session[^\n]{0,40}expired|security[._ -]?verification/i;
const STALE_OPERATION_PATTERN = /^(?:No query with (?:id|doc_id)|PersistedQueryNotFound)/i;
const PRE_EXECUTION_SCHEMA_PATTERN =
  /^(?:Cannot query field |Unknown (?:argument|type|field) |Variable .+ (?:is not defined|got invalid value|was not provided)|No query with (?:id|doc_id)(?:\s|:)+|PersistedQueryNotFound|A server error missing_required_variable_value)/i;
const PERMISSION_PATTERN = /permission|not authorized|unauthorized|access denied/i;

const AUTH_CODES: ReadonlySet<number> = new Set([102, 190, 463, 467, 1357001, 1357004]);
const RATE_LIMIT_CODES: ReadonlySet<number> = new Set([368, 1675004, 3252001]);
const TRANSIENT_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EPROTO',
  'ERR_BAD_RESPONSE',
  'ERR_NETWORK',
  'ERR_SSL_SSLV3_ALERT_CLOSE_NOTIFY',
]);
const TRANSIENT_TLS_MESSAGE_PATTERN = /sslv3_alert_close_notify|ssl alert number 0|close_notify/i;

/** Strips HTML tags, decodes common HTML entities, collapses whitespace, and trims. */
export function stripHtmlTags(input: string): string {
  const withoutTags = input.replace(/<[^>]*>/g, ' ');
  const decoded = withoutTags.replace(
    /&(?:amp|lt|gt|quot|#0?39|#x27|nbsp);/gi,
    (entity) => HTML_ENTITY_MAP[entity.toLowerCase()] ?? entity,
  );
  return decoded.replace(/\s+/g, ' ').trim();
}

/** Returns true when URL or text indicates an account verification/checkpoint gate. */
export function isCheckpointSignal(textOrUrl: string): boolean {
  return CHECKPOINT_PATTERN.test(textOrUrl);
}

/** Returns true when an error message indicates a stale or missing persisted operation ID. */
export function isStaleOperationMessage(message: string): boolean {
  return STALE_OPERATION_PATTERN.test(message.trim());
}

/** Returns true when an error message represents a pre-execution GraphQL schema/query failure. */
export function isPreExecutionSchemaErrorMessage(message: string): boolean {
  return PRE_EXECUTION_SCHEMA_PATTERN.test(message.trim());
}

function hasNonNullValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.some((item) => item !== null && item !== undefined);
  if (isRecord(value)) return Object.values(value).some((item) => item !== null && item !== undefined);
  return true;
}

/** Returns true when at least one response frame carries non-null resolved `data`. */
export function hasAnyNonNullData(frames: readonly Record<string, unknown>[]): boolean {
  return frames.some((frame) => hasNonNullValue(frame['data']));
}

function extractMarkupField(value: unknown): string | undefined {
  const raw = typeof value === 'string' ? value : isRecord(value) ? readString(value, '__html') : undefined;
  if (raw === undefined) return undefined;
  const cleaned = stripHtmlTags(raw);
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizeErrorEntry(entry: unknown, traceIdKey: string): RawGraphError | undefined {
  if (typeof entry === 'string') {
    const cleaned = stripHtmlTags(entry);
    return cleaned.length > 0 ? { message: cleaned } : undefined;
  }
  if (!isRecord(entry)) return undefined;
  const summary = extractMarkupField(entry['summary']);
  const description = extractMarkupField(entry['description']);
  const rawMsg = readString(entry, 'message');
  const cleanedMsg = rawMsg !== undefined ? stripHtmlTags(rawMsg) : '';
  const message = cleanedMsg.length > 0 ? cleanedMsg : (summary ?? description ?? 'Unknown upstream error');
  const code = toFiniteNumber(entry['code']);
  const subcode = toFiniteNumber(entry['subcode']) ?? toFiniteNumber(entry['error_subcode']);
  const type = readString(entry, 'type');
  const traceId = readString(entry, traceIdKey);
  return {
    message,
    ...(code !== undefined ? { code } : {}),
    ...(subcode !== undefined ? { subcode } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(traceId !== undefined ? { traceId } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(summary !== undefined ? { summary } : {}),
  };
}

/** Normalizes heterogeneous upstream GraphQL error entries while stripping HTML markup. */
export function normalizeRawGraphErrors(
  errors: readonly unknown[],
  traceIdKey: string = DEFAULT_WIRE_PROFILE.errorKeys.traceId,
): RawGraphError[] {
  const result: RawGraphError[] = [];
  for (const entry of errors) {
    const normalized = normalizeErrorEntry(entry, traceIdKey);
    if (normalized !== undefined) result.push(normalized);
  }
  return result;
}

function combineErrorText(error: RawGraphError): string {
  return [error.message, error.summary, error.description].filter(Boolean).join(' ');
}

function formatErrorDetails(errors: readonly RawGraphError[]): string | undefined {
  const lines = errors
    .map((err) => [err.message, err.summary, err.description].filter(Boolean).join(' - '))
    .filter((line) => line.length > 0);
  return lines.length > 0 ? lines.join('; ') : undefined;
}

function resolveUpstreamCategory(
  frames: readonly Record<string, unknown>[],
  errors: readonly RawGraphError[],
): { readonly category: MetaGraphErrorCategory; readonly preExecution: boolean } {
  const preExecEligible =
    !hasAnyNonNullData(frames) &&
    errors.length > 0 &&
    errors.every((err) => isPreExecutionSchemaErrorMessage(err.message));

  if (preExecEligible) {
    const isStale = errors.some((err) => isStaleOperationMessage(err.message));
    return { category: isStale ? 'stale_operation' : 'schema_drift', preExecution: true };
  }
  if (errors.some((e) => (e.code !== undefined && AUTH_CODES.has(e.code)) || e.type === 'OAuthException')) {
    return { category: 'auth', preExecution: false };
  }
  if (errors.some((e) => e.code === 2136001 || isCheckpointSignal(combineErrorText(e)))) {
    return { category: 'checkpoint', preExecution: false };
  }
  if (errors.some((e) => e.code !== undefined && RATE_LIMIT_CODES.has(e.code))) {
    return { category: 'rate_limit', preExecution: false };
  }
  if (errors.some((e) => e.code === 1675011)) {
    return { category: 'invalid_cursor', preExecution: false };
  }
  if (errors.some((e) => PERMISSION_PATTERN.test(combineErrorText(e)))) {
    return { category: 'permission', preExecution: false };
  }
  return { category: 'upstream', preExecution: false };
}

/** Classifies normalized upstream GraphQL errors using response frames to guard pre-execution flags. */
export function classifyUpstreamErrors(
  frames: readonly Record<string, unknown>[],
  errors: readonly RawGraphError[],
  operationKey?: string,
): MetaGraphError {
  const { category, preExecution } = resolveUpstreamCategory(frames, errors);
  const primary = errors[0];
  const code = primary?.code ?? errors.find((e) => e.code !== undefined)?.code;
  const subcode = primary?.subcode ?? errors.find((e) => e.subcode !== undefined)?.subcode;
  const traceId = primary?.traceId ?? errors.find((e) => e.traceId !== undefined)?.traceId;
  const details = formatErrorDetails(errors);

  return new MetaGraphError({
    category,
    message: primary?.message ?? 'Upstream request failed',
    retryable: false,
    preExecution,
    ...(code !== undefined ? { code } : {}),
    ...(subcode !== undefined ? { subcode } : {}),
    ...(traceId !== undefined ? { traceId } : {}),
    ...(operationKey !== undefined ? { operationKey } : {}),
    ...(details !== undefined ? { details } : {}),
  });
}

function mapHttpStatusRule(
  status: number,
  bodySnippet: string,
  finalUrl?: string,
): { readonly category: MetaGraphErrorCategory; readonly message: string; readonly retryable: boolean } {
  if ((finalUrl !== undefined && isCheckpointSignal(finalUrl)) || isCheckpointSignal(bodySnippet)) {
    return { category: 'checkpoint', message: `Checkpoint challenge triggered (HTTP ${status})`, retryable: false };
  }
  if (status === 401) return { category: 'auth', message: 'Authentication required (HTTP 401)', retryable: false };
  if (status === 429) return { category: 'rate_limit', message: 'Rate limit exceeded (HTTP 429)', retryable: false };
  if (status === 403) return { category: 'permission', message: 'Access forbidden (HTTP 403)', retryable: false };
  if (status === 502 || status === 503 || status === 504) {
    return { category: 'network', message: `Transient upstream gateway error (HTTP ${status})`, retryable: true };
  }
  return { category: 'upstream', message: `Upstream HTTP error (${status})`, retryable: false };
}

/** Classifies non-2xx HTTP status codes and checkpoint redirects into a `MetaGraphError`. */
export function classifyHttpStatus(
  status: number,
  bodySnippet: string,
  finalUrl?: string,
  operationKey?: string,
): MetaGraphError {
  const details = stripHtmlTags(bodySnippet).slice(0, 500);
  const rule = mapHttpStatusRule(status, bodySnippet, finalUrl);
  return new MetaGraphError({
    category: rule.category,
    message: rule.message,
    httpStatus: status,
    retryable: rule.retryable,
    preExecution: false,
    ...(operationKey !== undefined ? { operationKey } : {}),
    ...(details.length > 0 ? { details } : {}),
  });
}

function hasTransientSignal(value: unknown): boolean {
  if (value instanceof Error && TRANSIENT_TLS_MESSAGE_PATTERN.test(value.message)) {
    return true;
  }
  if (!isRecord(value)) return false;
  const code = readString(value, 'code');
  if (code !== undefined && TRANSIENT_NETWORK_CODES.has(code)) return true;
  const message = readString(value, 'message');
  return message !== undefined && TRANSIENT_TLS_MESSAGE_PATTERN.test(message);
}

/** Returns true when an error carries a transient Node/Axios/TLS network error code or close_notify message. */
export function isTransientNetworkError(error: unknown): boolean {
  if (hasTransientSignal(error)) return true;
  return isRecord(error) && hasTransientSignal(error['cause']);
}
