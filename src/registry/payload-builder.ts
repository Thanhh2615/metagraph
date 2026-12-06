import { DEFAULT_WIRE_PROFILE } from '../core/protocol/wire-profile.js';
import { isForbiddenKey } from '../core/utils/guard.js';
import type { FlagPresetMap, FlagValue, ResolvedOperation } from './types.js';

/** Optional variable-merging controls passed to `buildOperationVariables`. */
export interface BuildVariablesOptions {
  readonly relayFlagPrefix?: string;
  readonly liveProvidedVariables?: Readonly<Record<string, FlagValue>>;
  readonly stripUnknownArguments?: boolean;
}

function assignSafeEntries(
  target: Record<string, unknown>,
  source: Readonly<Record<string, unknown>> | undefined,
  requiredPrefix?: string,
): void {
  if (source === undefined) return;
  for (const [key, value] of Object.entries(source)) {
    if (isForbiddenKey(key) || value === undefined) continue;
    if (requiredPrefix !== undefined && (requiredPrefix.length === 0 || !key.startsWith(requiredPrefix))) {
      continue;
    }
    target[key] = value;
  }
}

function applyFlagPresets(
  target: Record<string, unknown>,
  presetNames: readonly string[] | undefined,
  presets: FlagPresetMap,
): void {
  if (presetNames === undefined) return;
  for (const name of presetNames) {
    if (isForbiddenKey(name) || !Object.hasOwn(presets, name)) continue;
    assignSafeEntries(target, presets[name]);
  }
}

function pruneUnknownArguments(
  merged: Record<string, unknown>,
  argumentNames: readonly string[] | undefined,
  relayFlagPrefix: string,
): Record<string, unknown> {
  if (argumentNames === undefined || argumentNames.length === 0) return merged;
  const allowed = new Set(argumentNames);
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(merged)) {
    const isRelayFlag = relayFlagPrefix.length > 0 && key.startsWith(relayFlagPrefix);
    if (allowed.has(key) || isRelayFlag) {
      filtered[key] = value;
    }
  }
  return filtered;
}

/**
 * Merges operation variables in deterministic precedence order without mutating inputs:
 * `flagPresets -> flagOverrides -> defaults -> callerVars -> liveProvidedVariables`,
 * optionally pruning unknown non-relay arguments when `argumentNames` is known.
 */
export function buildOperationVariables(
  spec: ResolvedOperation,
  presets: FlagPresetMap,
  callerVars: Readonly<Record<string, unknown>>,
  options?: BuildVariablesOptions,
): Record<string, unknown> {
  const relayFlagPrefix = options?.relayFlagPrefix ?? DEFAULT_WIRE_PROFILE.relayFlagPrefix;
  const merged: Record<string, unknown> = {};

  applyFlagPresets(merged, spec.flagPresets, presets);
  assignSafeEntries(merged, spec.flagOverrides);
  assignSafeEntries(merged, spec.defaults);
  assignSafeEntries(merged, callerVars);
  assignSafeEntries(merged, options?.liveProvidedVariables ?? spec.liveProvidedVariables, relayFlagPrefix);

  if (options?.stripUnknownArguments === true) {
    return pruneUnknownArguments(merged, spec.argumentNames, relayFlagPrefix);
  }
  return merged;
}
