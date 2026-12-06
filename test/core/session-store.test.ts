import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, mergeWireProfile } from '../../src/core/protocol/wire-profile.js';
import {
  SessionStore,
  type SessionFetcher,
} from '../../src/core/session/session-store.js';
import {
  buildSyntheticTokens,
  computeJazoest,
  extractTokensFromHtml,
  formatRequestCounter,
} from '../../src/core/session/token-extractor.js';

const USER_COOKIE = DEFAULT_WIRE_PROFILE.cookies.userId;
const ACTOR_COOKIE = DEFAULT_WIRE_PROFILE.cookies.activeActorId;

const REALISTIC_HTML = [
  '<html><head></head><body><script>',
  '"CsrfInitialData",[],{"token":"AQH\\/token123"},258;',
  '"CsrfInitData",[],{"token":"AQH\\/token123","async_get_token":"AG_tok"},258;',
  '"LSD",[],{"token":"LSD_abc"},323;',
  '{"server_revision":1018500123,"__spin_r":1018500123,"__spin_b":"trunk","__spin_t":1700000000,"haste_session":"20001.HYP:pkg.2.1","hsi":"7400000000000000000"}',
  '</script></body></html>',
].join('');

function createDeferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolveFn: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: () => {
      resolveFn?.();
    },
  };
}

async function catchMetaGraphError(promise: Promise<unknown>): Promise<MetaGraphError> {
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(MetaGraphError);
    if (error instanceof MetaGraphError) {
      return error;
    }
  }
  throw new Error('Expected MetaGraphError to be thrown');
}

describe('token-extractor', () => {
  it('computes jazoest and formats base-36 request counters deterministically', () => {
    expect(computeJazoest('AQG')).toBe('2217');
    expect(computeJazoest('')).toBe('');
    expect(formatRequestCounter(1)).toBe('1');
    expect(formatRequestCounter(10)).toBe('a');
    expect(formatRequestCounter(36)).toBe('10');
  });

  it('extracts tokens from fixture HTML using DEFAULT_WIRE_PROFILE and unescapes JSON slashes', () => {
    const partial = extractTokensFromHtml(REALISTIC_HTML, DEFAULT_WIRE_PROFILE);

    expect(partial.csrfToken).toBe('AQH/token123');
    expect(partial.csrfTokenAlt).toBe('AG_tok');
    expect(partial.lsdToken).toBe('LSD_abc');
    expect(partial.rev).toBe('1018500123');
    expect(partial.spinR).toBe('1018500123');
    expect(partial.spinB).toBe('trunk');
    expect(partial.spinT).toBe('1700000000');
    expect(partial.hasteSession).toBe('20001.HYP:pkg.2.1');
    expect(partial.hsi).toBe('7400000000000000000');

    const bundle = buildSyntheticTokens({ csrfToken: 'AQG' }, 1_700_000_500_000);
    expect(bundle.jazoest).toBe('2217');
    expect(bundle.spinT).toBe('1700000500');
    expect(bundle.reqSeq).toBe(1);
    expect(bundle.fetchedAt).toBe(1_700_000_500_000);
    expect(bundle.rev.length).toBeGreaterThan(0);
  });
});

describe('SessionStore', () => {
  it('resolves secondary actor cookie over primary user cookie and rejects expectedActorId mismatch before fetch (Review Focus #3a)', async () => {
    const fetcher = vi.fn<SessionFetcher>(async () => ({ html: REALISTIC_HTML }));
    const store = new SessionStore({
      cookies: `${USER_COOKIE}=100; ${ACTOR_COOKIE}=200; xs=secret==`,
      fetcher,
    });

    expect(store.getUserId()).toBe('100');
    expect(store.getActiveActorId()).toBe('200');

    const err = await catchMetaGraphError(
      store.ensureContext({ channel: 'web', expectedActorId: '100' }),
    );
    expect(err.category).toBe('validation');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects empty cookies or missing CSRF without silent anonymous downgrade, while allowing explicit anonymous mode (Review Focus #3b)', async () => {
    const fetcher = vi.fn<SessionFetcher>(async () => ({
      html: '<script>"LSD",[],{"token":"ANON_LSD"}</script>',
    }));

    const emptyStore = new SessionStore({ fetcher });
    const emptyErr = await catchMetaGraphError(emptyStore.ensureContext({ channel: 'web' }));
    expect(emptyErr.category).toBe('auth');
    expect(fetcher).not.toHaveBeenCalled();

    const missingCsrfStore = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher,
    });
    const csrfErr = await catchMetaGraphError(missingCsrfStore.ensureContext({ channel: 'web' }));
    expect(csrfErr.category).toBe('auth');
    expect(fetcher).toHaveBeenCalledTimes(1);

    const anonCtx = await emptyStore.ensureContext({ channel: 'web', anonymous: true });
    expect(anonCtx.anonymous).toBe(true);
    expect(anonCtx.userId).toBe('0');
    expect(anonCtx.activeActorId).toBe('0');
    expect(anonCtx.tokens.lsdToken).toBe('ANON_LSD');
    expect(anonCtx.tokens.jazoest).toBe(computeJazoest('ANON_LSD'));
  });

  it('deduplicates 10 concurrent refreshes with SingleFlight, enforces TTL, and invalidates on setActorId (Review Focus #3c)', async () => {
    let clock = 1_700_000_000_000;
    let fetchCount = 0;
    const fetcher = vi.fn<SessionFetcher>(async () => {
      fetchCount += 1;
      await Promise.resolve();
      return { html: REALISTIC_HTML };
    });

    const store = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher,
      tokenTtlMs: 5_000,
      now: () => clock,
    });

    const results = await Promise.all(
      Array.from({ length: 10 }, () => store.ensureContext({ channel: 'web' })),
    );
    expect(fetchCount).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(results.every((ctx) => ctx.tokens.csrfToken === 'AQH/token123')).toBe(true);
    expect(results.every((ctx) => ctx.activeActorId === '100')).toBe(true);

    expect(store.nextRequestSeq('web')).toBe(2);
    clock += 4_999;
    const cachedCtx = await store.ensureContext({ channel: 'web' });
    expect(fetchCount).toBe(1);
    expect(cachedCtx.tokens.reqSeq).toBe(2);

    clock += 1;
    await store.ensureContext({ channel: 'web' });
    expect(fetchCount).toBe(2);

    store.setActorId('300');
    const switchedCtx = await store.ensureContext({ channel: 'web', expectedActorId: '300' });
    expect(fetchCount).toBe(3);
    expect(switchedCtx.activeActorId).toBe('300');
    expect(switchedCtx.userId).toBe('100');
  });

  it('throws checkpoint error on checkpoint finalUrl or checkpoint HTML', async () => {
    const urlFetcher = vi.fn<SessionFetcher>(async () => ({
      html: REALISTIC_HTML,
      finalUrl: 'https://example.test/checkpoint/challenge',
    }));
    const urlStore = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher: urlFetcher,
    });
    const urlErr = await catchMetaGraphError(urlStore.ensureContext({ channel: 'web' }));
    expect(urlErr.category).toBe('checkpoint');

    const htmlFetcher = vi.fn<SessionFetcher>(async () => ({
      html: '<html><body>Please complete two_factor security verification</body></html>',
    }));
    const htmlStore = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher: htmlFetcher,
    });
    const htmlErr = await catchMetaGraphError(htmlStore.ensureContext({ channel: 'business' }));
    expect(htmlErr.category).toBe('checkpoint');
  });

  it('re-verifies expectedActorId after fetcher merges Set-Cookie headers', async () => {
    const fetcher = vi.fn<SessionFetcher>(async () => ({
      html: REALISTIC_HTML,
      setCookies: [`${ACTOR_COOKIE}=999; Path=/; HttpOnly`],
    }));
    const store = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher,
    });

    const err = await catchMetaGraphError(
      store.ensureContext({ channel: 'web', expectedActorId: '100' }),
    );
    expect(err.category).toBe('validation');
  });

  it('rejects pre-aborted signals, missing fetchers, and invalidates cleanly on actor cookie changes', async () => {
    const ac = new AbortController();
    ac.abort();
    const fetcher = vi.fn<SessionFetcher>(async () => ({ html: REALISTIC_HTML }));

    const noFetcherStore = new SessionStore({ cookies: `${USER_COOKIE}=100` });
    const missingErr = await catchMetaGraphError(noFetcherStore.ensureContext({ channel: 'web' }));
    expect(missingErr.category).toBe('auth');

    const store = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher,
    });
    const abortErr = await catchMetaGraphError(
      store.ensureContext({ channel: 'web', signal: ac.signal }),
    );
    expect(abortErr.category).toBe('aborted');
    expect(fetcher).not.toHaveBeenCalled();

    await store.ensureContext({ channel: 'web' });
    await store.ensureContext({ channel: 'business' });
    expect(fetcher).toHaveBeenCalledTimes(2);

    store.updateCookies('xs=rotated');
    await store.ensureContext({ channel: 'web' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(store.getCookieHeader()).toContain('xs=rotated');

    store.invalidate('web');
    await store.ensureContext({ channel: 'web' });
    await store.ensureContext({ channel: 'business' });
    expect(fetcher).toHaveBeenCalledTimes(3);

    store.updateCookies(`${USER_COOKIE}=200`);
    await store.ensureContext({ channel: 'business' });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('supports custom WireProfile cookie names, mergeSetCookieHeaders invalidation, and token overrides', async () => {
    const customProfile = mergeWireProfile({
      cookies: { userId: 'uid_main', activeActorId: 'uid_act' },
    });
    const fetcher = vi
      .fn<SessionFetcher>(async () => ({ html: REALISTIC_HTML }))
      .mockImplementationOnce(async () => ({
        html: REALISTIC_HTML,
        tokens: { csrfToken: 'OVERRIDE_CSRF', dyn: 'dyn_bitmap' },
        cookies: [{ name: 'uid_act', value: '555', expires: -1 }],
      }));

    const store = new SessionStore({
      cookies: 'uid_main=444; xs=tok',
      profile: customProfile,
      fetcher,
    });

    const ctx = await store.ensureContext({ channel: 'web' });
    expect(ctx.userId).toBe('444');
    expect(ctx.activeActorId).toBe('555');
    expect(ctx.tokens.csrfToken).toBe('OVERRIDE_CSRF');
    expect(ctx.tokens.dyn).toBe('dyn_bitmap');
    expect(fetcher).toHaveBeenCalledTimes(1);

    store.mergeSetCookieHeaders(['xs=rotated2; Path=/']);
    await store.ensureContext({ channel: 'web' });
    expect(fetcher).toHaveBeenCalledTimes(1);

    store.mergeSetCookieHeaders(['uid_act=777; Path=/']);
    const nextCtx = await store.ensureContext({ channel: 'web' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(nextCtx.activeActorId).toBe('777');
  });

  it('discards refresh cache write-back when setActorId or invalidate runs mid-flight', async () => {
    const gate1 = createDeferred();
    const fetcher = vi
      .fn<SessionFetcher>(async () => ({
        html: REALISTIC_HTML,
        tokens: { csrfToken: 'FRESH_300' },
      }))
      .mockImplementationOnce(async () => {
        await gate1.promise;
        return {
          html: REALISTIC_HTML,
          tokens: { csrfToken: 'STALE_100' },
        };
      });

    const store = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher,
    });

    const pending = store.ensureContext({ channel: 'web' });
    await Promise.resolve();
    store.setActorId('300');
    gate1.resolve();

    const firstCtx = await pending;
    expect(firstCtx.tokens.csrfToken).toBe('STALE_100');

    const nextCtx = await store.ensureContext({ channel: 'web', expectedActorId: '300' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(nextCtx.activeActorId).toBe('300');
    expect(nextCtx.tokens.csrfToken).toBe('FRESH_300');

    const gate2 = createDeferred();
    fetcher
      .mockImplementationOnce(async () => {
        await gate2.promise;
        return { html: REALISTIC_HTML, tokens: { csrfToken: 'BEFORE_INVALIDATE' } };
      })
      .mockImplementationOnce(async () => ({
        html: REALISTIC_HTML,
        tokens: { csrfToken: 'AFTER_INVALIDATE' },
      }));

    store.invalidate();
    const pending2 = store.ensureContext({ channel: 'web' });
    await Promise.resolve();
    store.invalidate('web');
    gate2.resolve();
    await pending2;

    const refreshedCtx = await store.ensureContext({ channel: 'web' });
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(refreshedCtx.tokens.csrfToken).toBe('AFTER_INVALIDATE');
  });

  it('rejects a joined concurrent caller with expectedActorId when fetch switches active actor cookie', async () => {
    const gate = createDeferred();
    const fetcher = vi.fn<SessionFetcher>(async () => {
      await gate.promise;
      return {
        html: REALISTIC_HTML,
        setCookies: [`${ACTOR_COOKIE}=200; Path=/; HttpOnly`],
      };
    });

    const store = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher,
    });

    const initiatorPromise = store.ensureContext({ channel: 'web' });
    const joinedPromise = store.ensureContext({ channel: 'web', expectedActorId: '100' });
    gate.resolve();

    const initiatorCtx = await initiatorPromise;
    expect(initiatorCtx.activeActorId).toBe('200');
    const joinedErr = await catchMetaGraphError(joinedPromise);
    expect(joinedErr.category).toBe('validation');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('prunes initial PageCookie[] against injected options.now() instead of wall-clock Date.now()', async () => {
    const simulatedNowMs = 1_500_000_000_000;
    const futureRelativeToInjectedSec = 1_600_000_000;
    const pastRelativeToInjectedSec = 1_400_000_000;
    const fetcher = vi.fn<SessionFetcher>(async () => ({ html: REALISTIC_HTML }));

    const store = new SessionStore({
      cookies: [
        { name: USER_COOKIE, value: '100', expires: futureRelativeToInjectedSec },
        { name: 'stale_init', value: 'gone', expires: pastRelativeToInjectedSec },
      ],
      now: () => simulatedNowMs,
      fetcher,
    });

    expect(store.getUserId()).toBe('100');
    expect(store.getCookieHeader()).toBe(`${USER_COOKIE}=100`);
    const ctx = await store.ensureContext({ channel: 'web' });
    expect(ctx.userId).toBe('100');
  });

  it('avoids false-positive checkpoint on healthy large HTML with script keywords while keeping real checkpoint gates', async () => {
    const noisyScript = `<script>var msgs=["checkpoint","two_factor","session ${'x'.repeat(200)} expired"];</script>`;
    const healthyLargeHtml = `<html><body>${'<div>ok</div>'.repeat(30_000)}${noisyScript}<script>"CsrfInitialData",[],{"token":"AQH_VALID"},258;</script></body></html>`;
    const healthyFetcher = vi.fn<SessionFetcher>(async () => ({ html: healthyLargeHtml }));
    const healthyStore = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher: healthyFetcher,
    });
    const ctx = await healthyStore.ensureContext({ channel: 'web' });
    expect(ctx.tokens.csrfToken).toBe('AQH_VALID');

    const formChallengeHtml = `<html><body><form method="post" action="/checkpoint/next"></form><script>"CsrfInitialData",[],{"token":"AQH_VALID"},258;</script></body></html>`;
    const formStore = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher: vi.fn<SessionFetcher>(async () => ({ html: formChallengeHtml })),
    });
    expect((await catchMetaGraphError(formStore.ensureContext({ channel: 'web' }))).category).toBe('checkpoint');
  });

  it('isolates anonymous: true fetches with empty cookieHeader without exposing stored cookies', async () => {
    const fetcher = vi.fn<SessionFetcher>(async (_ch, cookieHeader, _sig, anonymous) => {
      expect(cookieHeader).toBe('');
      expect(anonymous).toBe(true);
      return {
        html: '<script>"LSD",[],{"token":"ANON_ONLY_LSD"}</script>',
        setCookies: ['anon_temp=leak_check; Path=/'],
      };
    });
    const store = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=SECRET`,
      fetcher,
    });
    const anonCtx = await store.ensureContext({ channel: 'web', anonymous: true });
    expect(anonCtx.anonymous).toBe(true);
    expect(anonCtx.cookieHeader).toBe('');
    expect(anonCtx.userId).toBe('0');
    expect(anonCtx.activeActorId).toBe('0');
    expect(anonCtx.tokens.lsdToken).toBe('ANON_ONLY_LSD');
    expect(store.getCookieHeader()).toBe(`${USER_COOKIE}=100; xs=SECRET`);
  });

  it('isolates SingleFlight caller AbortSignal so Caller A aborting does not abort Caller B', async () => {
    const gate = createDeferred();
    let capturedSignal: AbortSignal | undefined;
    const fetcher = vi.fn<SessionFetcher>(async (_ch, _cookie, signal) => {
      capturedSignal = signal;
      await gate.promise;
      return { html: REALISTIC_HTML };
    });
    const store = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher,
    });

    const acA = new AbortController();
    const acB = new AbortController();
    const callerA = store.ensureContext({ channel: 'web', signal: acA.signal });
    const callerB = store.ensureContext({ channel: 'web', signal: acB.signal });

    await Promise.resolve();
    acA.abort();
    const errA = await catchMetaGraphError(callerA);
    expect(errA.category).toBe('aborted');
    expect(capturedSignal).toBeUndefined();

    gate.resolve();
    const ctxB = await callerB;
    expect(ctxB.tokens.csrfToken).toBe('AQH/token123');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('defaults token TTL to 300_000 ms (5 minutes)', async () => {
    let clock = 1_700_000_000_000;
    const fetcher = vi.fn<SessionFetcher>(async () => ({ html: REALISTIC_HTML }));
    const store = new SessionStore({
      cookies: `${USER_COOKIE}=100; xs=sec`,
      fetcher,
      now: () => clock,
    });

    await store.ensureContext({ channel: 'web' });
    clock += 299_999;
    await store.ensureContext({ channel: 'web' });
    expect(fetcher).toHaveBeenCalledTimes(1);

    clock += 1;
    await store.ensureContext({ channel: 'web' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
