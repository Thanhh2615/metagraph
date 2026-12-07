import { MetaGraphError } from '../core/protocol/errors.js';
import { escapeRawJsonStringControls, scanConcatenatedJson } from '../core/protocol/json-scanner.js';
import { isForbiddenKey, isRecord, readString } from '../core/utils/guard.js';
import { DEFAULT_MOBILE_PROFILE, type MobileWireProfile } from './profile.js';
import type {
  MobileErrorAttribution,
  MobileErrorClass,
  MobileScreenEmbeddedPayload,
  MobileScreenFunction,
  MobileScreenProp,
  MobileScreenState,
  ParsedScreenResponse,
  TwoFactorFlowContext,
} from './types.js';

const RESPONSE_PREFIX_PATTERN = /^for\s*\(\s*;\s*;\s*\)\s*;/;
const ACTION_NAME_PATTERN = /bk\.action\.(\w+)\.(\w+)/;

function toRecordFrames(items: readonly unknown[]): Record<string, unknown>[] {
  if (items.length === 0) throw new MetaGraphError({ category: 'parse', message: 'Empty mobile JSON response' });
  const frames: Record<string, unknown>[] = [];
  for (const item of items) {
    if (!isRecord(item)) throw new MetaGraphError({ category: 'parse', message: 'Expected JSON object frame in mobile response' });
    frames.push(item);
  }
  return frames;
}

/** Parses object, array, JSON string, or concatenated NDJSON mobile payloads into record frames. */
export function parseMobileFrames(data: unknown): Record<string, unknown>[] {
  if (isRecord(data)) return [data];
  if (Array.isArray(data)) return toRecordFrames(data);
  if (typeof data !== 'string') throw new MetaGraphError({ category: 'parse', message: 'Unsupported mobile response payload type' });
  const stripped = data.trimStart().replace(RESPONSE_PREFIX_PATTERN, '').trim();
  if (stripped.length === 0) throw new MetaGraphError({ category: 'parse', message: 'Empty mobile response body' });
  try {
    const parsed: unknown = JSON.parse(escapeRawJsonStringControls(stripped));
    return toRecordFrames(Array.isArray(parsed) ? parsed : [parsed]);
  } catch {
    return toRecordFrames(scanConcatenatedJson(stripped));
  }
}

function hasNonBlankMessage(entry: unknown): boolean {
  const msg = isRecord(entry) ? readString(entry, 'message') : undefined;
  return msg !== undefined && msg.trim().length > 0;
}

/** Classifies inline `error` / `errors` fields inside a decoded mobile JSON frame. */
export function classifyMobileErrors(record: Record<string, unknown>): MobileErrorClass {
  const singular = record['error'];
  if (singular !== undefined && singular !== null) return hasNonBlankMessage(singular) ? 'rejected' : 'unknown';
  const list = record['errors'];
  if (list === undefined || list === null) return 'none';
  if (!Array.isArray(list)) return 'unknown';
  if (list.length === 0) return 'none';
  return list.every(hasNonBlankMessage) ? 'rejected' : 'unknown';
}
const ESCAPED_ACCESS_TOKEN_PATTERN = /\{(?:[^}]{0,8192},\s*)?\\"access_token\\":\s*\\"([^\\"]{1,4096})\\"/;
const TWO_FACTOR_SCREEN_PATTERN = /,\s*35,\s*"([^"]{0,512}two_step_verification[^"]{0,512})"/;
const TWO_FACTOR_CONTEXT_PATTERN =
  /"two_step_verification_context"[^)]{0,512}\)\s*,\s*\(bk\.action\.array\.Make,\s*"([^"]{1,4096})"/;
const FALLBACK_ACTION_SLICE = 50;

function readChildRecord(parent: unknown, key: string): Record<string, unknown> | undefined {
  if (!isRecord(parent) || isForbiddenKey(key) || !Object.hasOwn(parent, key)) {
    return undefined;
  }
  const child = parent[key];
  return isRecord(child) ? child : undefined;
}

function parseError(message: string, cause?: unknown): MetaGraphError {
  return new MetaGraphError({
    category: 'parse',
    message,
    ...(cause !== undefined ? { cause } : {}),
  });
}

/** Extracts `<namespace>.<fn>` from a `bk.action.<ns>.<fn>` screen action expression. */
export function extractActionName(actionStr: string): string {
  if (!actionStr) return '';
  const match = ACTION_NAME_PATTERN.exec(actionStr);
  if (match?.[1] !== undefined && match[2] !== undefined) {
    return `${match[1]}.${match[2]}`;
  }
  return actionStr.slice(0, FALLBACK_ACTION_SLICE);
}

/** Extracts the raw JSON-serialized screen action bundle string from a GraphQL frame. */
export function extractScreenActionString(
  response: unknown,
  profile: MobileWireProfile = DEFAULT_MOBILE_PROFILE,
): string | undefined {
  const data = readChildRecord(response, 'data');
  const root = readChildRecord(data, profile.screenRootKey);
  const rootAction = readChildRecord(root, 'root_action');
  const action = readChildRecord(rootAction, 'action');
  const bundle = readChildRecord(action, 'action_bundle');
  return bundle !== undefined ? readString(bundle, profile.screenActionKey) : undefined;
}

function parseCallsite(rawCallsite: string | undefined): Record<string, unknown> | undefined {
  if (rawCallsite === undefined || rawCallsite.trim().length === 0) return {};
  const parsed: unknown = JSON.parse(rawCallsite);
  return isRecord(parsed) ? parsed : undefined;
}

function parseErrorAttribution(raw: unknown): MobileErrorAttribution | null {
  if (!isRecord(raw)) return null;
  const loggingId = readString(raw, 'logging_id');
  if (loggingId === undefined) return { raw };
  try {
    const parsed: unknown = JSON.parse(loggingId);
    if (!isRecord(parsed)) return { raw };
    const callsite = parseCallsite(readString(parsed, 'callsite'));
    const pushPhase = readString(parsed, 'push_phase');
    const version = readString(parsed, 'version');
    const requestId = readString(parsed, 'request_id');
    const rawRev = parsed['www_revision'];
    const wwwRevision = typeof rawRev === 'number' || typeof rawRev === 'string' ? rawRev : undefined;
    return {
      ...(callsite !== undefined ? { callsite } : {}),
      ...(pushPhase !== undefined ? { pushPhase } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
      ...(wwwRevision !== undefined ? { wwwRevision } : {}),
    };
  } catch {
    return { raw };
  }
}

function parseFunctions(ft: Record<string, unknown> | undefined): MobileScreenFunction[] {
  if (ft === undefined) return [];
  const list: MobileScreenFunction[] = [];
  for (const key of Object.getOwnPropertyNames(ft)) {
    if (isForbiddenKey(key)) continue;
    const rawFn = ft[key];
    list.push({ key, name: typeof rawFn === 'string' ? extractActionName(rawFn) : '' });
  }
  return list;
}

function parseStates(raw: unknown): MobileScreenState[] {
  if (!Array.isArray(raw)) return [];
  const items: MobileScreenState[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = readString(entry, 'id');
    const type = readString(entry, 'type');
    const inner = readChildRecord(entry, 'data');
    const key = inner !== undefined ? readString(inner, 'key') : undefined;
    items.push({
      ...(id !== undefined ? { id } : {}),
      ...(type !== undefined ? { type } : {}),
      ...(key !== undefined ? { key } : {}),
    });
  }
  return items;
}

function parseEmbeddedPayloads(raw: unknown): MobileScreenEmbeddedPayload[] {
  if (!Array.isArray(raw)) return [];
  const items: MobileScreenEmbeddedPayload[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = readString(entry, 'id');
    const payload = readChildRecord(entry, 'payload');
    const hasLayout = payload !== undefined && Boolean(payload['layout']);
    items.push({ ...(id !== undefined ? { id } : {}), hasLayout });
  }
  return items;
}

function parseProps(raw: unknown): MobileScreenProp[] {
  if (!Array.isArray(raw)) return [];
  const items: MobileScreenProp[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = readString(entry, 'id');
    const name = readString(entry, 'name');
    items.push({ ...(id !== undefined ? { id } : {}), ...(name !== undefined ? { name } : {}) });
  }
  return items;
}

/** Parses a mobile screen-bundle GraphQL response into structured actions, state, props, and token info. */
export function parseScreenResponse(
  response: unknown,
  profile: MobileWireProfile = DEFAULT_MOBILE_PROFILE,
): ParsedScreenResponse {
  const bundleActionStr = extractScreenActionString(response, profile);
  if (bundleActionStr === undefined || bundleActionStr.trim().length === 0) {
    throw parseError(`Missing ${profile.screenActionKey} in screen response`);
  }
  let parsedBundle: unknown;
  try {
    parsedBundle = JSON.parse(bundleActionStr);
  } catch (error: unknown) {
    throw parseError(`Malformed JSON in ${profile.screenActionKey}`, error);
  }
  if (!isRecord(parsedBundle)) {
    throw parseError(`Expected JSON object in ${profile.screenActionKey}`);
  }
  const layout = readChildRecord(parsedBundle, 'layout');
  const payload = readChildRecord(layout, profile.screenPayloadKey);
  const rawAction = payload !== undefined ? (readString(payload, 'action') ?? '') : '';
  const functions = parseFunctions(readChildRecord(payload, 'ft'));
  const states = parseStates(payload?.['data']);
  const embeddedPayloads = parseEmbeddedPayloads(payload?.['embedded_payloads']);
  const props = parseProps(payload?.['props']);
  const tokenMatch = ESCAPED_ACCESS_TOKEN_PATTERN.exec(rawAction);

  return {
    mainAction: rawAction.length > 0 ? extractActionName(rawAction) : null,
    functions,
    states,
    embeddedPayloads,
    props,
    errorAttribution: parseErrorAttribution(payload?.['error_attribution']),
    accessToken: tokenMatch?.[1] ?? null,
    raw: {
      bundleAction: parsedBundle,
      ftCount: functions.length,
      stateCount: states.length,
      embeddedCount: embeddedPayloads.length,
      propsCount: props.length,
    },
  };
}

/** Extracts two-factor screen identifier and verification context token from a screen challenge response. */
export function extractTwoFactorContext(
  response: unknown,
  profile: MobileWireProfile = DEFAULT_MOBILE_PROFILE,
): TwoFactorFlowContext {
  const parsed = parseScreenResponse(response, profile);
  const layout = readChildRecord(parsed.raw.bundleAction, 'layout');
  const payload = readChildRecord(layout, profile.screenPayloadKey);
  const actionStr = payload !== undefined ? (readString(payload, 'action') ?? '') : '';
  const screenName = TWO_FACTOR_SCREEN_PATTERN.exec(actionStr)?.[1];
  const context = TWO_FACTOR_CONTEXT_PATTERN.exec(actionStr)?.[1];
  return {
    ...(screenName !== undefined ? { screenName } : {}),
    ...(context !== undefined ? { context } : {}),
  };
}
