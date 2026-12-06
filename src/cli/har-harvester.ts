import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../core/protocol/wire-profile.js';
import { isForbiddenKey, isRecord, readString } from '../core/utils/guard.js';
import type { FlagValue, OperationChannel, OperationKind, OperationSpec, OverrideDocument } from '../registry/types.js';

const DIGITS_PATTERN = /^\d+$/;

/** Options accepted by `harvestFromHar`. */
export interface HarvestHarOptions {
  readonly baseOperations?: Readonly<Record<string, OperationSpec>>;
  readonly profile?: WireProfile;
  readonly now?: () => Date;
}

function isFlagValue(value: unknown): value is FlagValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  return typeof value === 'number' && Number.isFinite(value);
}

function extractFieldsFromParams(rawParams: unknown): Map<string, unknown> | undefined {
  if (!Array.isArray(rawParams) || rawParams.length === 0) return undefined;
  const fields = new Map<string, unknown>();
  for (const item of rawParams) {
    if (!isRecord(item)) continue;
    const name = readString(item, 'name');
    const value = readString(item, 'value');
    if (name !== undefined && !isForbiddenKey(name) && value !== undefined) {
      fields.set(name, value);
    }
  }
  return fields.size > 0 ? fields : undefined;
}

function extractFieldsFromJsonText(text: string): Map<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const fields = new Map<string, unknown>();
  for (const key of Object.getOwnPropertyNames(parsed)) {
    if (!isForbiddenKey(key)) fields.set(key, parsed[key]);
  }
  return fields;
}

function extractFieldsFromText(text: string, mimeType?: string): Map<string, unknown> | undefined {
  const mime = mimeType?.toLowerCase() ?? '';
  const trimmed = text.trimStart();
  if (mime.includes('application/json') || (!mime.includes('x-www-form-urlencoded') && trimmed.startsWith('{'))) {
    return extractFieldsFromJsonText(text);
  }
  const fields = new Map<string, unknown>();
  const params = new URLSearchParams(text);
  for (const [key, value] of params.entries()) {
    if (!isForbiddenKey(key)) fields.set(key, value);
  }
  return fields.size > 0 ? fields : undefined;
}

function parsePostFields(postData: Record<string, unknown>): Map<string, unknown> | undefined {
  const fromParams = extractFieldsFromParams(postData['params']);
  if (fromParams !== undefined) return fromParams;
  const text = readString(postData, 'text');
  if (text === undefined || text.length === 0) return undefined;
  return extractFieldsFromText(text, readString(postData, 'mimeType'));
}

function parseVariablesRecord(rawVariables: unknown): Record<string, unknown> | undefined {
  if (isRecord(rawVariables)) return rawVariables;
  if (typeof rawVariables !== 'string' || rawVariables.trim().length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(rawVariables);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function extractVariableMetadata(
  variables: Record<string, unknown> | undefined,
  relayFlagPrefix: string,
): { readonly flagOverrides?: Record<string, FlagValue>; readonly argumentNames?: string[] } {
  if (variables === undefined) return {};
  const flagOverrides: Record<string, FlagValue> = {};
  const argNames = new Set<string>();
  for (const key of Object.getOwnPropertyNames(variables)) {
    if (isForbiddenKey(key) || key.trim().length === 0) continue;
    const isRelayFlag = relayFlagPrefix.length > 0 && key.startsWith(relayFlagPrefix);
    const val = variables[key];
    if (isRelayFlag && isFlagValue(val)) flagOverrides[key] = val;
    if (!isRelayFlag) argNames.add(key);
  }
  const sortedArgs = [...argNames].sort();
  return {
    ...(Object.keys(flagOverrides).length > 0 ? { flagOverrides } : {}),
    ...(sortedArgs.length > 0 ? { argumentNames: sortedArgs } : {}),
  };
}

function readValidDocId(raw: unknown): string | undefined {
  if (typeof raw === 'string' && DIGITS_PATTERN.test(raw.trim())) return raw.trim();
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) {
    return String(raw);
  }
  return undefined;
}

function readOperationKind(raw: unknown): OperationKind | undefined {
  return raw === 'query' || raw === 'mutation' ? raw : undefined;
}

function extractOriginSafe(url: string): string {
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return '';
  }
}

function inferHarChannel(
  url: string,
  fields: Map<string, unknown>,
  profile: WireProfile,
): OperationChannel {
  const origin = extractOriginSafe(url);
  if (origin === profile.origins.business.toLowerCase()) return 'business';
  const rawCaller = fields.get(profile.formKeys.callerClass);
  const callerClass = typeof rawCaller === 'string' ? rawCaller.trim() : undefined;
  if (origin === profile.origins.mobileGraph.toLowerCase() || callerClass === profile.callerClasses.mobile) {
    return 'mobile';
  }
  return 'web';
}

function findChannelMatch(
  sortedKeys: readonly string[],
  friendlyName: string,
  baseOperations: Readonly<Record<string, OperationSpec>>,
  channel: OperationChannel,
): string | undefined {
  for (const key of sortedKeys) {
    if (isForbiddenKey(key)) continue;
    const spec = baseOperations[key];
    if (spec?.friendlyName === friendlyName && (spec.channel ?? 'web') === channel) return key;
  }
  return undefined;
}

/** Matches a GraphQL `friendlyName` to an existing operation key (prioritizing `channel`) or `unmapped.<friendlyName>`. */
export function resolveHarvestOperationKey(
  friendlyName: string,
  baseOperations?: Readonly<Record<string, OperationSpec>>,
  channel?: OperationChannel,
): string {
  if (baseOperations === undefined) return `unmapped.${friendlyName}`;
  const sortedKeys = Object.keys(baseOperations).sort();
  if (channel !== undefined) {
    const channelMatch = findChannelMatch(sortedKeys, friendlyName, baseOperations, channel);
    if (channelMatch !== undefined) return channelMatch;
  }
  for (const key of sortedKeys) {
    if (!isForbiddenKey(key) && baseOperations[key]?.friendlyName === friendlyName) return key;
  }
  return `unmapped.${friendlyName}`;
}

function parseHarEntry(
  entry: unknown,
  profile: WireProfile,
  baseOperations?: Readonly<Record<string, OperationSpec>>,
): { readonly key: string; readonly spec: Partial<OperationSpec> } | undefined {
  if (!isRecord(entry) || !isRecord(entry['request'])) return undefined;
  const req = entry['request'];
  if (readString(req, 'method')?.toUpperCase() !== 'POST') return undefined;
  const url = readString(req, 'url');
  if (url === undefined || !url.includes(profile.paths.graphql)) return undefined;
  if (!isRecord(req['postData'])) return undefined;

  const fields = parsePostFields(req['postData']);
  if (fields === undefined) return undefined;
  const rawName = fields.get(profile.formKeys.friendlyName);
  const friendlyName = typeof rawName === 'string' ? rawName.trim() : '';
  if (friendlyName.length === 0 || isForbiddenKey(friendlyName)) return undefined;

  const docId = readValidDocId(fields.get(profile.formKeys.docId));
  const kind = readOperationKind(fields.get('operationKind'));
  const vars = parseVariablesRecord(fields.get(profile.formKeys.variables));
  const meta = extractVariableMetadata(vars, profile.relayFlagPrefix);
  const channel = inferHarChannel(url, fields, profile);
  const spec: Partial<OperationSpec> = {
    friendlyName,
    ...(kind !== undefined ? { kind } : {}),
    ...(docId !== undefined ? { docId } : {}),
    ...meta,
  };
  return { key: resolveHarvestOperationKey(friendlyName, baseOperations, channel), spec };
}

/** Merges two harvested partial operation specs, preserving union-sorted `argumentNames` and flags. */
export function mergeHarvestedSpecs(
  existing: Partial<OperationSpec> | undefined,
  incoming: Partial<OperationSpec>,
): Partial<OperationSpec> {
  if (existing === undefined) return incoming;
  const mergedFlags =
    existing.flagOverrides !== undefined || incoming.flagOverrides !== undefined
      ? { ...existing.flagOverrides, ...incoming.flagOverrides }
      : undefined;
  const argSet = new Set<string>([...(existing.argumentNames ?? []), ...(incoming.argumentNames ?? [])]);
  const mergedArgs = argSet.size > 0 ? [...argSet].sort() : undefined;
  const docId = incoming.docId ?? existing.docId;
  const kind = incoming.kind ?? existing.kind;
  const friendlyName = incoming.friendlyName ?? existing.friendlyName;
  return {
    ...(friendlyName !== undefined ? { friendlyName } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(docId !== undefined ? { docId } : {}),
    ...(mergedFlags !== undefined ? { flagOverrides: mergedFlags } : {}),
    ...(mergedArgs !== undefined ? { argumentNames: mergedArgs } : {}),
  };
}

/** Extracts structural GraphQL operations from a HAR 1.2 payload while redacting all secrets and user inputs. */
export function harvestFromHar(harJson: unknown, options?: HarvestHarOptions): OverrideDocument {
  const profile = options?.profile ?? DEFAULT_WIRE_PROFILE;
  const now = options?.now ?? (() => new Date());
  const operations: Record<string, Partial<OperationSpec>> = {};
  const entries = isRecord(harJson) && isRecord(harJson['log']) ? harJson['log']['entries'] : undefined;
  if (!Array.isArray(entries)) {
    return { schemaVersion: 1, updatedAt: now().toISOString(), operations };
  }
  for (const entry of entries) {
    const parsed = parseHarEntry(entry, profile, options?.baseOperations);
    if (parsed === undefined || isForbiddenKey(parsed.key)) continue;
    operations[parsed.key] = mergeHarvestedSpecs(operations[parsed.key], parsed.spec);
  }
  return { schemaVersion: 1, updatedAt: now().toISOString(), operations };
}
