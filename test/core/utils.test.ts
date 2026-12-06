import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertSafeKey,
  isForbiddenKey,
  isRecord,
  readNumber,
  readString,
  toFiniteNumber,
} from '../../src/core/utils/guard.js';
import { raceWithAbort } from '../../src/core/utils/abort.js';
import { getExtensionForMime, getMimeType } from '../../src/core/utils/mime.js';
import { sleepAbortable, withRetry } from '../../src/core/utils/retry.js';
import { SingleFlight } from '../../src/core/utils/single-flight.js';
import { generateTotp } from '../../src/core/utils/totp.js';

describe('guard utilities', () => {
  it('narrows plain records and rejects arrays, primitives, and null', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(Object.create(null))).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('text')).toBe(false);
    expect(isRecord(42)).toBe(false);
  });

  it('reads own string and finite number properties safely', () => {
    const record: Record<string, unknown> = {
      name: 'alpha',
      count: 7,
      zero: 0,
      textNum: '12',
      badNum: NaN,
      infNum: Infinity,
    };
    expect(readString(record, 'name')).toBe('alpha');
    expect(readString(record, 'count')).toBeUndefined();
    expect(readString(record, 'toString')).toBeUndefined();
    expect(readString(record, '__proto__')).toBeUndefined();
    expect(readNumber(record, 'count')).toBe(7);
    expect(readNumber(record, 'zero')).toBe(0);
    expect(readNumber(record, 'textNum')).toBeUndefined();
    expect(readNumber(record, 'badNum')).toBeUndefined();
    expect(readNumber(record, 'infNum')).toBeUndefined();
    expect(readNumber(record, 'constructor')).toBeUndefined();
  });

  it('coerces numeric strings safely and rejects non-finite or blank inputs', () => {
    expect(toFiniteNumber(' 42.5 ')).toBe(42.5);
    expect(toFiniteNumber('0')).toBe(0);
    expect(toFiniteNumber(-15)).toBe(-15);
    expect(toFiniteNumber('NaN')).toBeUndefined();
    expect(toFiniteNumber('')).toBeUndefined();
    expect(toFiniteNumber('   ')).toBeUndefined();
    expect(toFiniteNumber(Infinity)).toBeUndefined();
    expect(toFiniteNumber(-Infinity)).toBeUndefined();
    expect(toFiniteNumber(true)).toBeUndefined();
    expect(toFiniteNumber(null)).toBeUndefined();
    expect(toFiniteNumber({})).toBeUndefined();
    expect(toFiniteNumber([])).toBeUndefined();
  });

  it('flags and rejects prototype-pollution keys', () => {
    expect(isForbiddenKey('__proto__')).toBe(true);
    expect(isForbiddenKey('constructor')).toBe(true);
    expect(isForbiddenKey('prototype')).toBe(true);
    expect(isForbiddenKey('toString')).toBe(false);
    expect(isForbiddenKey('operationKey')).toBe(false);
    expect(() => assertSafeKey('constructor')).toThrow();
    expect(() => assertSafeKey('__proto__')).toThrow();
    expect(() => assertSafeKey('safeField')).not.toThrow();
  });
});

describe('SingleFlight', () => {
  it('deduplicates concurrent calls per key and clears after settle', async () => {
    let calls = 0;
    const sf = new SingleFlight<number>();
    const p1 = sf.run('k', async () => {
      calls += 1;
      await sleepAbortable(15);
      return 7;
    });
    expect(sf.has('k')).toBe(true);
    expect(sf.size()).toBe(1);

    const [a, b, c] = await Promise.all([
      p1,
      sf.run('k', async () => {
        calls += 1;
        return 8;
      }),
      sf.run('other', async () => {
        calls += 1;
        return 9;
      }),
    ]);

    expect([a, b, c]).toEqual([7, 7, 9]);
    expect(calls).toBe(2);
    expect(sf.has('k')).toBe(false);
    expect(sf.size()).toBe(0);

    const next = await sf.run('k', async () => {
      calls += 1;
      return 11;
    });
    expect(next).toBe(11);
    expect(calls).toBe(3);
  });

  it('propagates rejections and clears key so retries run fresh', async () => {
    let calls = 0;
    const sf = new SingleFlight<string>();

    await expect(
      Promise.all([
        sf.run('fail', async () => {
          calls += 1;
          await sleepAbortable(10);
          throw new Error('upstream boom');
        }),
        sf.run('fail', async () => {
          calls += 1;
          return 'never';
        }),
      ]),
    ).rejects.toThrow('upstream boom');

    expect(calls).toBe(1);
    expect(sf.size()).toBe(0);

    const recovered = await sf.run('fail', async () => {
      calls += 1;
      return 'ok';
    });
    expect(recovered).toBe('ok');
    expect(calls).toBe(2);
  });
});

describe('retry utilities', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('aborts sleepAbortable immediately when pre-aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(sleepAbortable(5000, ac.signal)).rejects.toThrow(/aborted/i);
  });

  it('aborts sleepAbortable mid-sleep without waiting full duration', async () => {
    const ac = new AbortController();
    const timer = setTimeout(() => {
      ac.abort();
    }, 10);
    try {
      await expect(sleepAbortable(5000, ac.signal)).rejects.toThrow(/aborted/i);
    } finally {
      clearTimeout(timer);
    }
  });

  it('cleans up abort listener when sleepAbortable resolves normally', async () => {
    const ac = new AbortController();
    const removeSpy = vi.spyOn(ac.signal, 'removeEventListener');
    await sleepAbortable(5, ac.signal);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy.mock.calls[0]?.[0]).toBe('abort');
  });

  it('retries transient errors up to maxRetries and stops on non-retryable errors', async () => {
    const attempts: number[] = [];
    const result = await withRetry(
      async (attempt) => {
        attempts.push(attempt);
        if (attempt < 2) {
          throw new Error('transient');
        }
        return 'done';
      },
      {
        maxRetries: 3,
        baseDelayMs: 2,
        jitterRatio: 0,
        shouldRetry: (err) => err instanceof Error && err.message === 'transient',
      },
    );
    expect(result).toBe('done');
    expect(attempts).toEqual([0, 1, 2]);

    const fatalAttempts: number[] = [];
    await expect(
      withRetry(
        async (attempt) => {
          fatalAttempts.push(attempt);
          throw new Error('fatal');
        },
        {
          maxRetries: 3,
          baseDelayMs: 2,
          shouldRetry: () => false,
        },
      ),
    ).rejects.toThrow('fatal');
    expect(fatalAttempts).toEqual([0]);
  });

  it('bounds exponential backoff with maxDelayMs and respects AbortSignal during retries', async () => {
    vi.useFakeTimers();
    const timestamps: number[] = [];
    let calls = 0;

    const retryPromise = withRetry(
      async () => {
        calls += 1;
        timestamps.push(Date.now());
        throw new Error('retry-me');
      },
      {
        maxRetries: 3,
        baseDelayMs: 100,
        maxDelayMs: 150,
        jitterRatio: 0,
        shouldRetry: () => true,
      },
    );

    const assertion = expect(retryPromise).rejects.toThrow('retry-me');
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;

    expect(calls).toBe(4);
    const delays = timestamps.slice(1).map((t, i) => t - (timestamps[i] ?? t));
    expect(delays).toEqual([100, 150, 150]);

    const ac = new AbortController();
    let abortedCalls = 0;
    const abortedPromise = withRetry(
      async () => {
        abortedCalls += 1;
        throw new Error('still-failing');
      },
      {
        maxRetries: 5,
        baseDelayMs: 100,
        jitterRatio: 0,
        shouldRetry: () => true,
        signal: ac.signal,
      },
    );

    const abortedAssertion = expect(abortedPromise).rejects.toThrow(/aborted/i);
    await vi.advanceTimersByTimeAsync(20);
    ac.abort();
    await vi.advanceTimersByTimeAsync(200);
    await abortedAssertion;
    expect(abortedCalls).toBe(1);
  });
});

describe('totp', () => {
  it('generates RFC 6238 SHA-1 TOTP matching standard test vectors', () => {
    expect(generateTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', { timestampMs: 59_000 })).toBe(
      '287082',
    );
    expect(
      generateTotp('gezd gnbv-gy3t qojq gezd gnbv gy3t qojq====', {
        timestampMs: 59_000,
        digits: 8,
      }),
    ).toBe('94287082');
  });

  it('rejects empty or invalid Base32 secrets', () => {
    expect(() => generateTotp('')).toThrow();
    expect(() => generateTotp('   ---   ')).toThrow();
    expect(() => generateTotp('INVALID1890!')).toThrow();
    expect(() => generateTotp('GEZD=GNBV')).toThrow();
  });
});

describe('mime utilities', () => {
  it('resolves common media MIME types case-insensitively and falls back safely', () => {
    expect(getMimeType('clip.MP4')).toBe('video/mp4');
    expect(getMimeType('photo.webp')).toBe('image/webp');
    expect(getMimeType('/nested/dir/frame.JPEG')).toBe('image/jpeg');
    expect(getMimeType('png')).toBe('image/png');
    expect(getMimeType('.svg')).toBe('image/svg+xml');
    expect(getMimeType('unknown.xyz')).toBe('application/octet-stream');
    expect(getMimeType('dir.mp4/README')).toBe('application/octet-stream');
  });

  it('resolves canonical file extensions from MIME types', () => {
    expect(getExtensionForMime('image/jpeg')).toBe('jpg');
    expect(getExtensionForMime('image/png; charset=utf-8')).toBe('png');
    expect(getExtensionForMime('VIDEO/MP4')).toBe('mp4');
    expect(getExtensionForMime('application/x-unknown')).toBeUndefined();
  });
});

describe('raceWithAbort', () => {
  it('suppresses late rejections on pre-aborted and mid-flight aborted promises and removes listener on settle', async () => {
    const preAc = new AbortController();
    preAc.abort();
    let rejectLatePre: ((err: Error) => void) | undefined;
    const latePrePromise = new Promise<string>((_res, rej) => { rejectLatePre = rej; });
    await expect(raceWithAbort(latePrePromise, preAc.signal, () => new Error('aborted-pre'))).rejects.toThrow('aborted-pre');
    rejectLatePre?.(new Error('late-pre-failure'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    const midAc = new AbortController();
    let rejectLateMid: ((err: Error) => void) | undefined;
    const lateMidPromise = new Promise<string>((_res, rej) => { rejectLateMid = rej; });
    const midRace = raceWithAbort(lateMidPromise, midAc.signal, () => new Error('aborted-mid'));
    midAc.abort();
    await expect(midRace).rejects.toThrow('aborted-mid');
    rejectLateMid?.(new Error('late-mid-failure'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    const okAc = new AbortController();
    const removeSpy = vi.spyOn(okAc.signal, 'removeEventListener');
    await expect(raceWithAbort(Promise.resolve('done'), okAc.signal, () => new Error('unused'))).resolves.toBe('done');
    expect(removeSpy).toHaveBeenCalledTimes(1);
  });
});
