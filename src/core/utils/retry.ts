/** Options configuring bounded exponential backoff retries. */
export interface RetryOptions {
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs?: number;
  readonly jitterRatio?: number;
  readonly shouldRetry: (error: unknown, attempt: number) => boolean;
  readonly signal?: AbortSignal;
}

type AttemptResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

function createAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    if (/aborted/i.test(signal.reason.message)) {
      return signal.reason;
    }
    return new Error(`Operation aborted: ${signal.reason.message}`, { cause: signal.reason });
  }
  return new Error('Operation aborted');
}

function normalizeMaxRetries(maxRetries: number): number {
  if (!Number.isFinite(maxRetries) || maxRetries <= 0) {
    return 0;
  }
  return Math.floor(maxRetries);
}

function computeBackoffDelayMs(attempt: number, options: RetryOptions): number {
  const base = Number.isFinite(options.baseDelayMs) && options.baseDelayMs > 0
    ? options.baseDelayMs
    : 0;
  const rawDelay = base * (2 ** attempt);
  const maxDelay = options.maxDelayMs !== undefined && Number.isFinite(options.maxDelayMs)
    ? Math.max(0, options.maxDelayMs)
    : rawDelay;
  const capped = Math.min(rawDelay, maxDelay);
  const ratio = options.jitterRatio !== undefined && Number.isFinite(options.jitterRatio)
    ? Math.min(1, Math.max(0, options.jitterRatio))
    : 0;
  if (ratio === 0 || capped === 0) {
    return capped;
  }
  const factor = 1 - ratio + Math.random() * ratio;
  return Math.max(0, Math.round(capped * factor));
}

async function executeAttempt<T>(
  fn: (attempt: number) => Promise<T>,
  attempt: number,
): Promise<AttemptResult<T>> {
  try {
    return { ok: true, value: await fn(attempt) };
  } catch (error: unknown) {
    return { ok: false, error };
  }
}

/** Waits for the specified milliseconds unless interrupted by an AbortSignal. */
export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  const delayMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  if (delayMs === 0) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(createAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Retries an async operation using bounded exponential backoff and optional jitter. */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const maxRetries = normalizeMaxRetries(options.maxRetries);
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options.signal?.aborted) {
      throw createAbortError(options.signal);
    }
    const result = await executeAttempt(fn, attempt);
    if (result.ok) {
      return result.value;
    }
    if (options.signal?.aborted) {
      throw createAbortError(options.signal);
    }
    if (attempt >= maxRetries || !options.shouldRetry(result.error, attempt)) {
      throw result.error;
    }
    await sleepAbortable(computeBackoffDelayMs(attempt, options), options.signal);
  }
  throw new Error('Retry loop exhausted unexpectedly');
}
