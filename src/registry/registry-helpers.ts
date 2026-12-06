import { isForbiddenKey } from '../core/utils/guard.js';
import type { FlagPresetMap, FlagValue, OperationSpec } from './types.js';

/** Safely reads an own property from an object record, guarding against prototype-pollution keys. */
export function ownValue<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  if (record === undefined || isForbiddenKey(key) || !Object.hasOwn(record, key)) return undefined;
  return record[key];
}

function assignSafeMapEntries<T>(
  target: Record<string, T>,
  source: Readonly<Record<string, T>> | undefined,
): void {
  if (source === undefined) return;
  for (const [key, value] of Object.entries(source)) {
    if (!isForbiddenKey(key) && value !== undefined) target[key] = value;
  }
}

/** Merges two optional plain records while filtering forbidden keys and undefined values. */
export function mergeSafeRecord<T>(
  base: Readonly<Record<string, T>> | undefined,
  patch: Readonly<Record<string, T>> | undefined,
): Record<string, T> | undefined {
  if (base === undefined && patch === undefined) return undefined;
  const result: Record<string, T> = {};
  assignSafeMapEntries(result, base);
  assignSafeMapEntries(result, patch);
  return result;
}

function copyDefinedEntries(target: Record<string, unknown>, source: Partial<OperationSpec> | undefined): void {
  if (source === undefined) return;
  for (const [key, value] of Object.entries(source)) {
    if (!isForbiddenKey(key) && value !== undefined) target[key] = value;
  }
}

/** Merges two partial operation specifications uniformly, sanitizing nested flag and default maps. */
export function mergeOperationPatch(
  base: Partial<OperationSpec> | undefined,
  patch: Partial<OperationSpec> | undefined,
): Partial<OperationSpec> {
  if (base === undefined && patch === undefined) return {};
  const merged: Record<string, unknown> = {};
  copyDefinedEntries(merged, base);
  copyDefinedEntries(merged, patch);
  const flagOverrides = mergeSafeRecord(base?.flagOverrides, patch?.flagOverrides);
  const defaults = mergeSafeRecord(base?.defaults, patch?.defaults);
  return {
    ...merged,
    ...(flagOverrides !== undefined ? { flagOverrides } : {}),
    ...(defaults !== undefined ? { defaults } : {}),
  };
}

function applyPresetLayer(
  target: Record<string, Record<string, FlagValue>>,
  layer: FlagPresetMap | undefined,
): void {
  if (layer === undefined) return;
  for (const [presetName, flags] of Object.entries(layer)) {
    if (isForbiddenKey(presetName)) continue;
    target[presetName] = mergeSafeRecord(target[presetName], flags) ?? {};
  }
}

/** Merges ordered flag preset layers into a single sanitized `FlagPresetMap`. */
export function mergePresetLayers(...layers: Array<FlagPresetMap | undefined>): FlagPresetMap {
  const result: Record<string, Record<string, FlagValue>> = {};
  for (const layer of layers) {
    applyPresetLayer(result, layer);
  }
  return result;
}

/** Builds a deduplicated fallback `docId` list preserving `prevDocId` without duplicating `activeDocId`. */
export function buildDeduplicatedFallbacks(
  existing: readonly string[] | undefined,
  activeDocId: string,
  prevDocId?: string,
): string[] {
  const seen = new Set<string>([activeDocId]);
  const next: string[] = [];
  for (const candidate of existing ?? []) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    next.push(candidate);
  }
  if (prevDocId !== undefined && !seen.has(prevDocId)) next.push(prevDocId);
  return next;
}
