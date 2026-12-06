import { isForbiddenKey } from '../core/utils/guard.js';
import type { FlagPresetMap, FlagValue, OperationSpec, OverrideDocument } from '../registry/types.js';

/** Single Relay flag difference detected between base and candidate operation specs. */
export interface FlagChange {
  readonly flag: string;
  readonly before: FlagValue | undefined;
  readonly after: FlagValue | undefined;
}

/** Operation `docId` difference detected between base and candidate specs. */
export interface DocIdChange {
  readonly key: string;
  readonly friendlyName: string;
  readonly before: string | undefined;
  readonly after: string;
}

/** Argument list delta (`added` and `removed`) for a single operation key. */
export interface ArgChange {
  readonly key: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

/** Structured comparison report produced by `diffManifests`. */
export interface ManifestDiffReport {
  readonly changedDocIds: readonly DocIdChange[];
  readonly changedFlags: readonly { readonly key: string; readonly changes: readonly FlagChange[] }[];
  readonly changedArgs: readonly ArgChange[];
  readonly unmappedOperations: readonly string[];
  readonly unchangedCount: number;
}

function readOwnFlag(record: Readonly<Record<string, FlagValue>> | undefined, key: string): FlagValue | undefined {
  if (record === undefined || isForbiddenKey(key) || !Object.hasOwn(record, key)) return undefined;
  return record[key];
}

function collectFlagChanges(
  baseFlags: Readonly<Record<string, FlagValue>> | undefined,
  patchFlags: Readonly<Record<string, FlagValue>> | undefined,
): FlagChange[] {
  if (patchFlags === undefined) return [];
  const allFlags = new Set<string>([
    ...Object.keys(baseFlags ?? {}),
    ...Object.keys(patchFlags),
  ]);
  const changes: FlagChange[] = [];
  for (const flag of [...allFlags].sort()) {
    if (isForbiddenKey(flag)) continue;
    const before = readOwnFlag(baseFlags, flag);
    const after = readOwnFlag(patchFlags, flag);
    if (before !== after) changes.push({ flag, before, after });
  }
  return changes;
}

function collectArgChanges(
  key: string,
  baseArgs: readonly string[] | undefined,
  patchArgs: readonly string[] | undefined,
): ArgChange | undefined {
  if (patchArgs === undefined) return undefined;
  const baseSet = new Set<string>(baseArgs ?? []);
  const patchSet = new Set<string>(patchArgs);
  const added = [...patchSet].filter((arg) => !baseSet.has(arg)).sort();
  const removed = [...baseSet].filter((arg) => !patchSet.has(arg)).sort();
  if (added.length === 0 && removed.length === 0) return undefined;
  return { key, added, removed };
}

function readBaseSpec(base: Readonly<Record<string, OperationSpec>>, key: string): OperationSpec | undefined {
  if (isForbiddenKey(key) || !Object.hasOwn(base, key)) return undefined;
  return base[key];
}

function assignSafeFlags(
  target: Record<string, FlagValue>,
  source: Readonly<Record<string, FlagValue>> | undefined,
): boolean {
  if (source === undefined) return false;
  let wrote = false;
  for (const [k, v] of Object.entries(source)) {
    if (isForbiddenKey(k)) continue;
    target[k] = v;
    wrote = true;
  }
  return wrote;
}

function applyPresetFlags(
  target: Record<string, FlagValue>,
  presetNames: readonly string[] | undefined,
  presets: FlagPresetMap | undefined,
): boolean {
  if (presets === undefined || presetNames === undefined) return false;
  let hasAny = false;
  for (const presetName of presetNames) {
    if (isForbiddenKey(presetName) || !Object.hasOwn(presets, presetName)) continue;
    if (assignSafeFlags(target, presets[presetName])) hasAny = true;
  }
  return hasAny;
}

function resolveBaseFlags(
  baseSpec: OperationSpec,
  presets: FlagPresetMap | undefined,
): Record<string, FlagValue> | undefined {
  const merged: Record<string, FlagValue> = {};
  const fromPresets = applyPresetFlags(merged, baseSpec.flagPresets, presets);
  const fromOverrides = assignSafeFlags(merged, baseSpec.flagOverrides);
  return fromPresets || fromOverrides ? merged : undefined;
}

interface DiffAccumulator {
  readonly changedDocIds: DocIdChange[];
  readonly changedFlags: Array<{ readonly key: string; readonly changes: readonly FlagChange[] }>;
  readonly changedArgs: ArgChange[];
  readonly unmappedOperations: string[];
  unchangedCount: number;
}

function diffSingleOperation(
  key: string,
  baseSpec: OperationSpec,
  patch: Partial<OperationSpec>,
  presets: FlagPresetMap | undefined,
  acc: DiffAccumulator,
): void {
  let modified = false;
  if (patch.docId !== undefined && patch.docId !== baseSpec.docId) {
    acc.changedDocIds.push({
      key,
      friendlyName: patch.friendlyName ?? baseSpec.friendlyName,
      before: baseSpec.docId,
      after: patch.docId,
    });
    modified = true;
  }
  const flagDelta = collectFlagChanges(resolveBaseFlags(baseSpec, presets), patch.flagOverrides);
  if (flagDelta.length > 0) {
    acc.changedFlags.push({ key, changes: flagDelta });
    modified = true;
  }
  const argDelta = collectArgChanges(key, baseSpec.argumentNames, patch.argumentNames);
  if (argDelta !== undefined) {
    acc.changedArgs.push(argDelta);
    modified = true;
  }
  if (!modified) acc.unchangedCount += 1;
}

/** Compares a candidate `OverrideDocument` against a base operation map and produces a structured diff report. */
export function diffManifests(
  base: Readonly<Record<string, OperationSpec>>,
  candidate: OverrideDocument,
  presets?: FlagPresetMap,
): ManifestDiffReport {
  const acc: DiffAccumulator = {
    changedDocIds: [],
    changedFlags: [],
    changedArgs: [],
    unmappedOperations: [],
    unchangedCount: 0,
  };

  for (const key of Object.keys(candidate.operations).sort()) {
    if (isForbiddenKey(key)) continue;
    const patch = candidate.operations[key];
    if (patch === undefined) continue;
    const baseSpec = readBaseSpec(base, key);
    if (baseSpec === undefined) {
      acc.unmappedOperations.push(key);
      continue;
    }
    diffSingleOperation(key, baseSpec, patch, presets, acc);
  }

  return acc;
}
