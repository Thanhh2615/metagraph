import { MetaGraphError } from '../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../core/protocol/wire-profile.js';
import { buildDiscoveryScript } from '../core/transport/browser-scripts.js';
import { type Logger, NOOP_LOGGER, type PageDriver } from '../core/transport/contracts.js';
import { raceWithAbort } from '../core/utils/abort.js';
import { isForbiddenKey, isRecord, readString } from '../core/utils/guard.js';
import { SingleFlight } from '../core/utils/single-flight.js';
import type { DiscoveryPatch, FlagValue, ResolvedOperation } from './types.js';

const DEFAULT_DISCOVERY_TIMEOUT_MS = 10_000;
const DOC_ID_PATTERN = /^\d+$/;

/** Configuration options for `LiveDiscovery`. */
export interface LiveDiscoveryOptions {
  readonly page: PageDriver;
  readonly profile?: WireProfile;
  readonly logger?: Logger;
  readonly timeoutMs?: number;
}

function normalizeTimeoutMs(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : DEFAULT_DISCOVERY_TIMEOUT_MS;
}

function createAbortError(operationKey: string): MetaGraphError {
  return new MetaGraphError({
    category: 'aborted',
    message: 'Live discovery aborted',
    operationKey,
  });
}

function isFlagValue(value: unknown): value is FlagValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  return typeof value === 'number' && Number.isFinite(value);
}

function extractProvidedVariables(
  raw: unknown,
  relayFlagPrefix: string,
): Record<string, FlagValue> | undefined {
  if (!isRecord(raw) || relayFlagPrefix.length === 0) return undefined;
  const result: Record<string, FlagValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isForbiddenKey(key) || !key.startsWith(relayFlagPrefix) || !isFlagValue(value)) continue;
    result[key] = value;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function extractArgumentNames(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length === 0 || isForbiddenKey(item)) continue;
    result.push(item);
  }
  return result.length > 0 ? result : undefined;
}

function buildProbeArgs(spec: ResolvedOperation, timeoutMs: number): Readonly<Record<string, unknown>> {
  return {
    friendlyName: spec.friendlyName,
    kind: spec.kind,
    timeoutMs,
    ...(spec.moduleHint !== undefined ? { moduleHint: spec.moduleHint } : {}),
    ...(spec.entrypointHints !== undefined ? { entrypointHints: [...spec.entrypointHints] } : {}),
  };
}

/** Probes runtime browser module descriptors with `SingleFlight` deduplication per operation key. */
export class LiveDiscovery {
  private readonly page: PageDriver;
  private readonly profile: WireProfile;
  private readonly logger: Logger;
  private readonly timeoutMs: number;
  private readonly discoveryScript: string;
  private readonly flight = new SingleFlight<DiscoveryPatch | null>();

  constructor(options: LiveDiscoveryOptions) {
    this.page = options.page;
    this.profile = options.profile ?? DEFAULT_WIRE_PROFILE;
    this.logger = options.logger ?? NOOP_LOGGER;
    this.timeoutMs = normalizeTimeoutMs(options.timeoutMs);
    this.discoveryScript = buildDiscoveryScript(this.profile);
  }

  /** Discovers updated `docId`, relay flag providers, and argument names for `operationKey`. */
  async discover(
    operationKey: string,
    spec: ResolvedOperation,
    signal?: AbortSignal,
  ): Promise<DiscoveryPatch | null> {
    if (signal?.aborted) throw createAbortError(operationKey);
    const sharedProbe = this.flight.run(operationKey, () => this.probeOperation(operationKey, spec));
    return raceWithAbort(sharedProbe, signal, () => createAbortError(operationKey));
  }

  private async probeOperation(operationKey: string, spec: ResolvedOperation): Promise<DiscoveryPatch | null> {
    const probeArgs = buildProbeArgs(spec, this.timeoutMs);
    let raw: unknown;
    try {
      raw = await this.page.evaluate<unknown, readonly [Readonly<Record<string, unknown>>]>(
        this.discoveryScript,
        [probeArgs],
      );
    } catch (error: unknown) {
      if (error instanceof MetaGraphError && error.category === 'aborted') throw error;
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn('[metagraph:discovery] Operation discovery unavailable', { operationKey, reason });
      return null;
    }
    return this.parseProbeResult(operationKey, raw);
  }

  private parseProbeResult(operationKey: string, raw: unknown): DiscoveryPatch | null {
    if (!isRecord(raw)) {
      return this.logUnavailable(operationKey, 'Invalid discovery payload');
    }
    if (raw['found'] !== true) {
      return this.logUnavailable(operationKey, readString(raw, 'reason') ?? 'Operation descriptor not found');
    }
    const docId = readString(raw, 'docId');
    if (docId === undefined || !DOC_ID_PATTERN.test(docId)) {
      return this.logUnavailable(operationKey, 'Invalid or missing numeric docId');
    }
    const providedVariables = extractProvidedVariables(raw['providedVariables'], this.profile.relayFlagPrefix);
    const argumentNames = extractArgumentNames(raw['argumentNames']);
    return {
      docId,
      ...(providedVariables !== undefined ? { providedVariables } : {}),
      ...(argumentNames !== undefined ? { argumentNames } : {}),
    };
  }

  private logUnavailable(operationKey: string, reason: string): null {
    this.logger.warn('[metagraph:discovery] Operation discovery unavailable', { operationKey, reason });
    return null;
  }
}
