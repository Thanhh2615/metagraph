import { MetaGraphError } from '../core/protocol/errors.js';
import { isForbiddenKey, isRecord, readNumber, readString } from '../core/utils/guard.js';
import type {
  BrowserDispatchStrategy,
  FlagPresetMap,
  FlagValue,
  ManifestDocument,
  OperationChannel,
  OperationKind,
  OperationSpec,
  OperationTransport,
  OverrideDocument,
  RegistryBundle,
} from './types.js';

/** Validation diagnostic emitted when inspecting a registry bundle. */
export interface ValidationIssue {
  readonly severity: 'error' | 'warning';
  readonly path: string;
  readonly message: string;
}

const DOC_ID_PATTERN = /^\d+$/;
const ALLOWED_KINDS: ReadonlySet<OperationKind> = new Set(['query', 'mutation']);
const ALLOWED_CHANNELS: ReadonlySet<OperationChannel> = new Set(['web', 'business', 'mobile']);
const ALLOWED_TRANSPORTS: ReadonlySet<OperationTransport> = new Set(['any', 'http', 'browser']);
const ALLOWED_STRATEGIES: ReadonlySet<BrowserDispatchStrategy> = new Set(['xhr', 'relay']);

function throwIfErrors(issues: readonly ValidationIssue[], summary: string): void {
  const errors = issues.filter((issue) => issue.severity === 'error');
  if (errors.length === 0) return;
  const details = errors.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
  throw new MetaGraphError({
    category: 'validation',
    message: `${summary}: ${errors[0]?.message ?? 'Invalid document'}`,
    details,
  });
}

function isFlagValue(value: unknown): value is FlagValue {
  if (typeof value === 'boolean' || typeof value === 'string' || value === null) return true;
  return typeof value === 'number' && Number.isFinite(value);
}

function hasNestedForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  if (Array.isArray(value)) return value.some((item) => hasNestedForbiddenKey(item, depth + 1));
  if (!isRecord(value)) return false;
  return Object.getOwnPropertyNames(value).some(
    (key) => isForbiddenKey(key) || hasNestedForbiddenKey(value[key], depth + 1),
  );
}

function parseFlagRecord(raw: unknown, path: string, issues: ValidationIssue[]): Record<string, FlagValue> | undefined {
  if (!isRecord(raw)) {
    issues.push({ severity: 'error', path, message: 'Expected a plain flag object' });
    return undefined;
  }
  const result: Record<string, FlagValue> = {};
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (isForbiddenKey(key) || key.trim().length === 0) {
      issues.push({ severity: 'error', path: `${path}.${key}`, message: 'Invalid or forbidden key' });
      continue;
    }
    const val = raw[key];
    if (!isFlagValue(val)) {
      issues.push({ severity: 'error', path: `${path}.${key}`, message: 'Flag value must be a finite scalar or null' });
      continue;
    }
    result[key] = val;
  }
  return result;
}

function parsePresetMap(raw: unknown, path: string, issues: ValidationIssue[]): Record<string, Readonly<Record<string, FlagValue>>> {
  if (!isRecord(raw)) {
    issues.push({ severity: 'error', path, message: 'Expected a plain presets object' });
    return {};
  }
  const presets: Record<string, Readonly<Record<string, FlagValue>>> = {};
  for (const presetName of Object.getOwnPropertyNames(raw)) {
    if (isForbiddenKey(presetName) || presetName.trim().length === 0) {
      issues.push({ severity: 'error', path: `${path}.${presetName}`, message: 'Invalid or forbidden preset key' });
      continue;
    }
    const parsed = parseFlagRecord(raw[presetName], `${path}.${presetName}`, issues);
    if (parsed !== undefined) presets[presetName] = parsed;
  }
  return presets;
}

function readOptionalString(
  raw: Record<string, unknown>,
  key: string,
  path: string,
  issues: ValidationIssue[],
  allowEmpty = false,
): string | undefined {
  if (!Object.hasOwn(raw, key) || raw[key] === undefined) return undefined;
  const value = readString(raw, key);
  if (value === undefined || (!allowEmpty && value.trim().length === 0)) {
    issues.push({ severity: 'error', path: `${path}.${key}`, message: `${key} must be a non-empty string` });
    return undefined;
  }
  return value;
}

function readOptionalEnum<T extends string>(
  raw: Record<string, unknown>,
  key: string,
  allowed: ReadonlySet<T>,
  path: string,
  issues: ValidationIssue[],
): T | undefined {
  if (!Object.hasOwn(raw, key) || raw[key] === undefined) return undefined;
  const value = readString(raw, key);
  for (const candidate of allowed) {
    if (candidate === value) return candidate;
  }
  issues.push({ severity: 'error', path: `${path}.${key}`, message: `Invalid ${key} value` });
  return undefined;
}

function readOptionalStringList(
  raw: Record<string, unknown>,
  key: string,
  path: string,
  issues: ValidationIssue[],
  pattern?: RegExp,
): string[] | undefined {
  if (!Object.hasOwn(raw, key) || raw[key] === undefined) return undefined;
  const list = raw[key];
  if (!Array.isArray(list)) {
    issues.push({ severity: 'error', path: `${path}.${key}`, message: `${key} must be an array of strings` });
    return undefined;
  }
  const validated: string[] = [];
  for (const [index, entry] of list.entries()) {
    if (typeof entry !== 'string' || entry.trim().length === 0 || (pattern && !pattern.test(entry))) {
      issues.push({ severity: 'error', path: `${path}.${key}[${index}]`, message: `Invalid entry in ${key}` });
      continue;
    }
    validated.push(entry);
  }
  return validated;
}

function parseOperationIdentity(
  raw: Record<string, unknown>,
  path: string,
  issues: ValidationIssue[],
  requireIdentity: boolean,
): Pick<Partial<OperationSpec>, 'friendlyName' | 'kind' | 'docId' | 'clientDocId'> {
  const friendlyName = readOptionalString(raw, 'friendlyName', path, issues);
  const kind = readOptionalEnum(raw, 'kind', ALLOWED_KINDS, path, issues);
  const docId = readOptionalString(raw, 'docId', path, issues);
  if (docId !== undefined && !DOC_ID_PATTERN.test(docId)) {
    issues.push({ severity: 'error', path: `${path}.docId`, message: 'docId must contain digits only' });
  }
  const clientDocId = readOptionalString(raw, 'clientDocId', path, issues);
  if (requireIdentity) {
    if (friendlyName === undefined) issues.push({ severity: 'error', path: `${path}.friendlyName`, message: 'friendlyName is required' });
    if (kind === undefined) issues.push({ severity: 'error', path: `${path}.kind`, message: 'kind is required' });
    if (docId === undefined && clientDocId === undefined) {
      issues.push({ severity: 'error', path, message: 'Operation requires numeric docId or clientDocId' });
    }
  }
  return {
    ...(friendlyName !== undefined ? { friendlyName } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(docId !== undefined ? { docId } : {}),
    ...(clientDocId !== undefined ? { clientDocId } : {}),
  };
}

function parseOperationPayloadFields(
  raw: Record<string, unknown>,
  path: string,
  issues: ValidationIssue[],
  knownPresets?: ReadonlySet<string>,
): Partial<OperationSpec> {
  const flagPresets = readOptionalStringList(raw, 'flagPresets', path, issues);
  for (const [index, name] of (flagPresets ?? []).entries()) {
    if (knownPresets !== undefined && !knownPresets.has(name)) {
      issues.push({ severity: 'error', path: `${path}.flagPresets[${index}]`, message: `Unknown flagPreset '${name}'` });
    }
  }
  const rawOverrides = Object.hasOwn(raw, 'flagOverrides') ? raw['flagOverrides'] : undefined;
  const flagOverrides = rawOverrides !== undefined ? parseFlagRecord(rawOverrides, `${path}.flagOverrides`, issues) : undefined;
  const rawDefaults = Object.hasOwn(raw, 'defaults') ? raw['defaults'] : undefined;
  const defaults = rawDefaults !== undefined && isRecord(rawDefaults) && !hasNestedForbiddenKey(rawDefaults) ? { ...rawDefaults } : undefined;
  if (rawDefaults !== undefined && defaults === undefined) {
    issues.push({ severity: 'error', path: `${path}.defaults`, message: 'Invalid or forbidden keys in defaults' });
  }
  const fallbackDocIds = readOptionalStringList(raw, 'fallbackDocIds', path, issues, DOC_ID_PATTERN);
  const responsePaths = readOptionalStringList(raw, 'responsePaths', path, issues);
  const argumentNames = readOptionalStringList(raw, 'argumentNames', path, issues);
  return {
    ...(fallbackDocIds !== undefined ? { fallbackDocIds } : {}),
    ...(flagPresets !== undefined ? { flagPresets } : {}),
    ...(flagOverrides !== undefined ? { flagOverrides } : {}),
    ...(defaults !== undefined ? { defaults } : {}),
    ...(responsePaths !== undefined ? { responsePaths } : {}),
    ...(argumentNames !== undefined ? { argumentNames } : {}),
  };
}

function parseOperationEntry(
  raw: unknown,
  path: string,
  issues: ValidationIssue[],
  options: { readonly requireIdentity: boolean; readonly knownPresets?: ReadonlySet<string> },
): Partial<OperationSpec> {
  if (!isRecord(raw)) {
    issues.push({ severity: 'error', path, message: 'Operation entry must be an object' });
    return {};
  }
  const channel = readOptionalEnum(raw, 'channel', ALLOWED_CHANNELS, path, issues);
  const transport = readOptionalEnum(raw, 'transport', ALLOWED_TRANSPORTS, path, issues);
  const browserStrategy = readOptionalEnum(raw, 'browserStrategy', ALLOWED_STRATEGIES, path, issues);
  const moduleHint = readOptionalString(raw, 'moduleHint', path, issues);
  const entrypointHints = readOptionalStringList(raw, 'entrypointHints', path, issues);
  const callerClass = readOptionalString(raw, 'callerClass', path, issues);
  const analyticsTags = readOptionalStringList(raw, 'analyticsTags', path, issues);
  const notes = readOptionalString(raw, 'notes', path, issues, true);
  return {
    ...parseOperationIdentity(raw, path, issues, options.requireIdentity),
    ...parseOperationPayloadFields(raw, path, issues, options.knownPresets),
    ...(channel !== undefined ? { channel } : {}),
    ...(transport !== undefined ? { transport } : {}),
    ...(browserStrategy !== undefined ? { browserStrategy } : {}),
    ...(moduleHint !== undefined ? { moduleHint } : {}),
    ...(entrypointHints !== undefined ? { entrypointHints } : {}),
    ...(callerClass !== undefined ? { callerClass } : {}),
    ...(analyticsTags !== undefined ? { analyticsTags } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
}

function parseOperationMap(
  rawOps: unknown,
  issues: ValidationIssue[],
  options: { readonly requireIdentity: boolean; readonly knownPresets?: ReadonlySet<string> },
): Record<string, Partial<OperationSpec>> {
  if (!isRecord(rawOps)) {
    issues.push({ severity: 'error', path: 'operations', message: 'operations must be a plain object' });
    return {};
  }
  const operations: Record<string, Partial<OperationSpec>> = {};
  for (const opKey of Object.getOwnPropertyNames(rawOps)) {
    if (isForbiddenKey(opKey) || opKey.trim().length === 0) {
      issues.push({ severity: 'error', path: `operations.${opKey}`, message: 'Invalid or forbidden operation key' });
      continue;
    }
    operations[opKey] = parseOperationEntry(rawOps[opKey], `operations.${opKey}`, issues, options);
  }
  return operations;
}

function collectDuplicateDocIdWarnings(operations: Readonly<Record<string, OperationSpec>>, issues: ValidationIssue[]): void {
  const seen = new Map<string, { readonly docId: string; readonly firstKey: string }>();
  for (const key of Object.getOwnPropertyNames(operations)) {
    if (isForbiddenKey(key)) continue;
    const rawSpec: unknown = operations[key];
    if (!isRecord(rawSpec)) continue;
    const friendlyName = readString(rawSpec, 'friendlyName')?.trim();
    const docId = readString(rawSpec, 'docId')?.trim();
    if (!friendlyName || !docId) continue;
    const signature = `${friendlyName}\0${readString(rawSpec, 'channel') ?? 'web'}`;
    const prev = seen.get(signature);
    if (prev === undefined) {
      seen.set(signature, { docId, firstKey: key });
      continue;
    }
    if (prev.docId !== docId) {
      issues.push({
        severity: 'warning',
        path: `operations.${key}`,
        message: `Conflicting docId '${docId}' for ${friendlyName}; '${prev.firstKey}' uses '${prev.docId}'`,
      });
    }
  }
}

/** Validates a relay flag preset document (`schemaVersion === 1`) and returns a normalized `FlagPresetMap`. */
export function validatePresetDocument(raw: unknown): FlagPresetMap {
  if (!isRecord(raw)) throw new MetaGraphError({ category: 'validation', message: 'Preset document must be an object' });
  const issues: ValidationIssue[] = [];
  if (readNumber(raw, 'schemaVersion') !== 1) issues.push({ severity: 'error', path: 'schemaVersion', message: 'schemaVersion must equal 1' });
  const presets = parsePresetMap(raw['presets'], 'presets', issues);
  throwIfErrors(issues, 'Invalid preset document');
  return presets;
}

/** Validates an operation manifest document (`schemaVersion === 1`) against optional known preset names. */
export function validateManifestDocument(raw: unknown, knownPresets?: ReadonlySet<string>): ManifestDocument {
  if (!isRecord(raw)) throw new MetaGraphError({ category: 'validation', message: 'Manifest document must be an object' });
  const issues: ValidationIssue[] = [];
  if (readNumber(raw, 'schemaVersion') !== 1) issues.push({ severity: 'error', path: 'schemaVersion', message: 'schemaVersion must equal 1' });
  const revision = readOptionalString(raw, 'revision', 'manifest', issues);
  const domain = readOptionalString(raw, 'domain', 'manifest', issues);
  const parsed = parseOperationMap(raw['operations'], issues, { requireIdentity: true, ...(knownPresets !== undefined ? { knownPresets } : {}) });
  throwIfErrors(issues, 'Invalid manifest document');
  const operations: Record<string, OperationSpec> = {};
  for (const [key, entry] of Object.entries(parsed)) {
    if (entry.friendlyName !== undefined && entry.kind !== undefined) {
      operations[key] = { ...entry, friendlyName: entry.friendlyName, kind: entry.kind };
    }
  }
  return { schemaVersion: 1, ...(revision !== undefined ? { revision } : {}), ...(domain !== undefined ? { domain } : {}), operations };
}

/** Validates a partial operation/preset override document (`schemaVersion === 1`). */
export function validateOverrideDocument(raw: unknown): OverrideDocument {
  if (!isRecord(raw)) throw new MetaGraphError({ category: 'validation', message: 'Override document must be an object' });
  const issues: ValidationIssue[] = [];
  if (readNumber(raw, 'schemaVersion') !== 1) issues.push({ severity: 'error', path: 'schemaVersion', message: 'schemaVersion must equal 1' });
  const updatedAt = readOptionalString(raw, 'updatedAt', 'override', issues);
  if (updatedAt === undefined) issues.push({ severity: 'error', path: 'updatedAt', message: 'updatedAt is required' });
  const revision = readOptionalString(raw, 'revision', 'override', issues);
  const presets = Object.hasOwn(raw, 'presets') && raw['presets'] !== undefined ? parsePresetMap(raw['presets'], 'presets', issues) : undefined;
  const operations = parseOperationMap(raw['operations'], issues, { requireIdentity: false });
  throwIfErrors(issues, 'Invalid override document');
  return { schemaVersion: 1, updatedAt: updatedAt ?? '', ...(revision !== undefined ? { revision } : {}), ...(presets !== undefined ? { presets } : {}), operations };
}

/** Collects validation errors and duplicate `friendlyName` conflict warnings across a `RegistryBundle`. */
export function validateRegistryBundle(bundle: RegistryBundle): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const parsedPresets = parsePresetMap(bundle.presets, 'presets', issues);
  const knownPresets = new Set(Object.keys(parsedPresets));
  parseOperationMap(bundle.operations, issues, { requireIdentity: true, knownPresets });
  collectDuplicateDocIdWarnings(bundle.operations, issues);
  return issues;
}
