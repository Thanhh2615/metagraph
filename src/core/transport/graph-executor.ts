import type { LiveDiscovery } from '../../registry/live-discovery.js';
import type { OperationRegistry } from '../../registry/operation-registry.js';
import { buildOperationVariables } from '../../registry/payload-builder.js';
import type { ResolvedOperation } from '../../registry/types.js';
import { MetaGraphError } from '../protocol/errors.js';
import { parseWireResponse, type ParsedWireResponse } from '../protocol/response-parser.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../protocol/wire-profile.js';
import type { SessionChannel, SessionContext, SessionStore } from '../session/session-store.js';
import { type Logger, NOOP_LOGGER, type TransportAdapter, type TransportMode } from './contracts.js';
import {
  buildGraphRequest,
  createExecutorAbortError,
  type ExecuteOptions,
  type ExecutionResult,
  type ExecutionRun,
  type FallbackOutcome,
  hasSpecChanged,
  isMeaningfulDiscoveryPatch,
  normalizeMaxFallbacks,
  selectFallbackCandidates,
  toExecutionResult,
} from './executor-helpers.js';

export type { ExecuteOptions, ExecutionResult } from './executor-helpers.js';

/** Construction options for `GraphExecutor`. */
export interface GraphExecutorOptions {
  readonly registry: OperationRegistry;
  readonly session: SessionStore;
  readonly httpTransport: TransportAdapter;
  readonly browserTransport?: TransportAdapter;
  readonly discovery?: LiveDiscovery;
  readonly mode?: TransportMode;
  readonly autoDiscover?: boolean;
  readonly stripUnknownArguments?: boolean;
  readonly maxFallbackDocIds?: number;
  readonly profile?: WireProfile;
  readonly logger?: Logger;
}

/** Coordinates registry resolution, session management, transport routing, and bounded self-healing. */
export class GraphExecutor {
  private readonly registry: OperationRegistry;
  private readonly session: SessionStore;
  private readonly httpTransport: TransportAdapter;
  private readonly browserTransport: TransportAdapter | undefined;
  private readonly discovery: LiveDiscovery | undefined;
  private readonly mode: TransportMode;
  private readonly autoDiscover: boolean;
  private readonly stripUnknownArguments: boolean;
  private readonly maxFallbackDocIds: number;
  private readonly profile: WireProfile;
  private readonly logger: Logger;

  constructor(options: GraphExecutorOptions) {
    this.registry = options.registry;
    this.session = options.session;
    this.httpTransport = options.httpTransport;
    this.browserTransport = options.browserTransport;
    this.discovery = options.discovery;
    this.mode = options.mode ?? 'auto';
    this.autoDiscover = options.autoDiscover ?? true;
    this.stripUnknownArguments = options.stripUnknownArguments ?? false;
    this.maxFallbackDocIds = normalizeMaxFallbacks(options.maxFallbackDocIds);
    this.profile = options.profile ?? DEFAULT_WIRE_PROFILE;
    this.logger = options.logger ?? NOOP_LOGGER;
  }

  /** Executes a registered GraphQL operation with auth refresh and pre-execution self-healing. */
  async execute<T = unknown>(
    operationKey: string,
    variables: Readonly<Record<string, unknown>> = {},
    options?: ExecuteOptions,
  ): Promise<ExecutionResult<T>> {
    if (options?.signal?.aborted) throw createExecutorAbortError(operationKey);
    const spec = this.registry.resolve(operationKey);
    const adapter = this.selectTransport(spec, options);
    const run: ExecutionRun = {
      spec, adapter, variables, options, authRetried: false, fallbackAttempted: false, discoveryAttempted: false,
    };
    try {
      const parsed = await this.dispatchWithAuthRetry(run, this.stripUnknownArguments);
      return toExecutionResult<T>(spec, spec.docId, adapter.name, parsed, false);
    } catch (error: unknown) {
      if (!(error instanceof MetaGraphError)) throw error;
      return this.recoverFromError<T>(run, error);
    }
  }

  private async recoverFromError<T>(run: ExecutionRun, initialError: MetaGraphError): Promise<ExecutionResult<T>> {
    let activeError = initialError;
    if (!activeError.preExecution) throw activeError;
    if (activeError.category === 'stale_operation' && !run.fallbackAttempted) {
      run.fallbackAttempted = true;
      const fallback = await this.tryFallbacks<T>(run, activeError);
      if (fallback.ok) return fallback.result;
      activeError = fallback.error;
    }
    const canDiscover =
      activeError.preExecution &&
      (activeError.category === 'stale_operation' || activeError.category === 'schema_drift') &&
      !run.discoveryAttempted &&
      this.autoDiscover &&
      this.discovery !== undefined;
    if (!canDiscover) throw activeError;
    run.discoveryAttempted = true;
    return this.tryDiscoveryHeal<T>(run, activeError);
  }

  private async tryFallbacks<T>(run: ExecutionRun, activeError: MetaGraphError): Promise<FallbackOutcome<T>> {
    const candidates = selectFallbackCandidates(run.spec, this.maxFallbackDocIds);
    let latestError = activeError;
    for (const candidate of candidates) {
      if (run.options?.signal?.aborted) throw createExecutorAbortError(run.spec.key);
      const outcome = await this.trySingleFallback<T>(run, candidate);
      if (outcome.ok) return outcome;
      latestError = outcome.error;
    }
    return { ok: false, error: latestError };
  }

  private async trySingleFallback<T>(run: ExecutionRun, candidate: string): Promise<FallbackOutcome<T>> {
    try {
      const parsed = await this.dispatchWithAuthRetry(run, this.stripUnknownArguments, candidate);
      this.registry.promoteFallbackDocId(run.spec.key, candidate);
      return { ok: true, result: toExecutionResult<T>(run.spec, candidate, run.adapter.name, parsed, true) };
    } catch (error: unknown) {
      if (!(error instanceof MetaGraphError)) throw error;
      if (!error.preExecution || (error.category !== 'stale_operation' && error.category !== 'schema_drift')) throw error;
      return { ok: false, error };
    }
  }

  private async tryDiscoveryHeal<T>(run: ExecutionRun, activeError: MetaGraphError): Promise<ExecutionResult<T>> {
    if (this.discovery === undefined) throw activeError;
    const patch = await this.discovery.discover(run.spec.key, run.spec, run.options?.signal);
    const latest = this.registry.resolve(run.spec.key);
    const shouldRecord =
      patch !== null && isMeaningfulDiscoveryPatch(latest, patch, this.registry.getPresets());
    if (shouldRecord) {
      await this.registry.recordDiscovery(run.spec.key, patch);
    }
    const refreshedSpec = shouldRecord ? this.registry.resolve(run.spec.key) : latest;
    if (!shouldRecord && !hasSpecChanged(run.spec, refreshedSpec)) {
      throw activeError;
    }
    run.spec = refreshedSpec;
    const nextAdapter = this.selectTransport(run.spec, run.options);
    const nextRun: ExecutionRun = { ...run, adapter: nextAdapter };
    const parsed = await this.dispatchWithAuthRetry(nextRun, true);
    this.logger.info('[metagraph:executor] Operation healed via live discovery', {
      operationKey: run.spec.key,
      docId: run.spec.docId,
    });
    return toExecutionResult<T>(run.spec, run.spec.docId, nextAdapter.name, parsed, true);
  }

  private async dispatchWithAuthRetry(
    run: ExecutionRun,
    stripUnknownArguments: boolean,
    docIdOverride?: string,
  ): Promise<ParsedWireResponse> {
    const context = await this.acquireContext(run.spec, run.options, false);
    try {
      return await this.sendAndParse(run, context, stripUnknownArguments, docIdOverride);
    } catch (error: unknown) {
      if (!(error instanceof MetaGraphError) || error.category !== 'auth' || run.authRetried) throw error;
      run.authRetried = true;
      const refreshed = await this.acquireContext(run.spec, run.options, true);
      return this.sendAndParse(run, refreshed, stripUnknownArguments, docIdOverride);
    }
  }

  private async sendAndParse(
    run: ExecutionRun,
    context: SessionContext,
    stripUnknownArguments: boolean,
    docIdOverride?: string,
  ): Promise<ParsedWireResponse> {
    const mergedVariables = buildOperationVariables(run.spec, this.registry.getPresets(), run.variables, {
      relayFlagPrefix: this.profile.relayFlagPrefix,
      stripUnknownArguments,
    });
    const request = buildGraphRequest(run.spec, mergedVariables, run.options, docIdOverride);
    const raw = await run.adapter.send(request, context, run.options?.signal);
    return parseWireResponse(raw, {
      profile: this.profile,
      operationKey: run.spec.key,
      ...(run.options?.allowErrorFrames !== undefined ? { allowErrorFrames: run.options.allowErrorFrames } : {}),
    });
  }

  private async acquireContext(
    spec: ResolvedOperation,
    options: ExecuteOptions | undefined,
    forceRefresh: boolean,
  ): Promise<SessionContext> {
    const channel: SessionChannel = spec.channel === 'business' ? 'business' : 'web';
    if (!forceRefresh) this.session.nextRequestSeq(channel);
    return this.session.ensureContext({
      channel,
      forceRefresh,
      ...(options?.expectedActorId !== undefined ? { expectedActorId: options.expectedActorId } : {}),
      ...(options?.anonymous !== undefined ? { anonymous: options.anonymous } : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });
  }

  private selectTransport(spec: ResolvedOperation, options?: ExecuteOptions): TransportAdapter {
    const requested = options?.transport;
    if (requested === 'http') return this.httpTransport;
    if (requested === 'browser') return this.requireBrowserTransport(spec.key);
    if (this.mode === 'browser') return this.requireBrowserTransport(spec.key);
    if (this.mode === 'http') {
      if (spec.transport === 'browser') {
        throw new MetaGraphError({
          category: 'validation',
          operationKey: spec.key,
          message: `Operation '${spec.key}' requires browser transport, which is disabled in 'http' mode`,
        });
      }
      return this.httpTransport;
    }
    return spec.transport === 'browser' ? this.requireBrowserTransport(spec.key) : this.httpTransport;
  }

  private requireBrowserTransport(operationKey: string): TransportAdapter {
    if (this.browserTransport !== undefined) return this.browserTransport;
    throw new MetaGraphError({
      category: 'validation',
      operationKey,
      message: `Operation '${operationKey}' requires browser transport, but no PageDriver was configured`,
    });
  }
}
