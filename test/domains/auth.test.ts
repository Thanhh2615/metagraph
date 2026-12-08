import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import axios, { type AxiosAdapter } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../src/core/protocol/wire-profile.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import type { PageDriver, TransportAdapter } from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import { HttpTransport } from '../../src/core/transport/http-transport.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import { validateManifestDocument, validatePresetDocument } from '../../src/registry/validator.js';
import {
  applyCookiesToPage,
  checkLiveUid,
  checkLiveUids,
  detectCheckpointFromUrl,
  formatCookieHeader,
  generateTwoFactorCode,
  getPageCookieString,
  getTwoFactorCode,
  inspectPageCheckpoint,
  isSessionAuthenticated,
  loginWithCookies,
  loginWithCredentials,
  parseCookieString,
  startLogin,
  verifyScrapingWarning,
} from '../../src/domains/auth/index.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

async function buildAuthRegistry(): Promise<OperationRegistry> {
  const presetsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
  );
  const authRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/web/auth.json'), 'utf8'),
  );
  const presets = validatePresetDocument(presetsRaw);
  const manifest = validateManifestDocument(authRaw, new Set(Object.keys(presets)));
  return OperationRegistry.create({ bundled: { presets, operations: manifest.operations } });
}

describe('domains/auth cookies and local TOTP', () => {
  it('parses cookie strings, injects missing user cookie, and formats headers', () => {
    const parsed = parseCookieString({
      cookieString: 'session_secret=abc; device_token=xyz',
      userId: '100001234',
    });

    expect(parsed).toEqual([
      {
        name: 'device_token',
        value: 'xyz',
        domain: '.example.invalid',
        path: '/',
      },
      {
        name: 'session_secret',
        value: 'abc',
        domain: '.example.invalid',
        path: '/',
      },
      {
        name: 'session_uid',
        value: '100001234',
        domain: '.example.invalid',
        path: '/',
      },
    ]);

    expect(formatCookieHeader(parsed)).toBe(
      'device_token=xyz; session_secret=abc; session_uid=100001234',
    );
  });

  it('reads and applies page cookies via optional PageDriver methods with validation errors when missing', async () => {
    const minimalPage: PageDriver = {
      evaluate: async () => {
        throw new Error('evaluate should not be called in cookie test');
      },
      cookies: async () => [
        { name: 'session_uid', value: '555', domain: '.example.invalid', path: '/' },
        { name: 'other', value: 'skip', domain: '.other.invalid', path: '/' },
      ],
    };

    await expect(
      getPageCookieString({ page: minimalPage, domain: '.example.invalid' }),
    ).resolves.toBe('session_uid=555');

    await expect(
      applyCookiesToPage(minimalPage, 'session_uid=555'),
    ).rejects.toMatchObject({ category: 'validation' });

    const setCookies = vi.fn(async () => undefined);
    const reload = vi.fn(async () => undefined);
    const capablePage: PageDriver = {
      ...minimalPage,
      setCookies,
      reload,
    };

    const applied = await applyCookiesToPage(capablePage, 'session_secret=tok', {
      userId: '555',
      reload: true,
      profile: DEFAULT_WIRE_PROFILE,
    });
    expect(setCookies).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(applied.some((c) => c.name === 'session_uid' && c.value === '555')).toBe(true);
  });

  it('generates RFC 6238 TOTP codes locally without network calls', () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const result = generateTwoFactorCode(secret, { timestampMs: 59_000 });
    expect(result).toEqual({
      code: '287082',
      periodSeconds: 30,
      digits: 6,
      remainingSeconds: 1,
    });
    expect(getTwoFactorCode(secret, { timestampMs: 59_000 })).toBe('287082');

    expect(() => generateTwoFactorCode('   ')).toThrowError(MetaGraphError);
  });
});

describe('domains/auth session-check and live UID probing', () => {
  it('classifies neutral checkpoint URLs and evaluates authenticated page state', async () => {
    expect(detectCheckpointFromUrl('https://web.example.invalid/home')).toEqual({
      detected: false,
      category: 'none',
      url: 'https://web.example.invalid/home',
    });
    expect(detectCheckpointFromUrl('https://web.example.invalid/two_step_verification/two_factor/')).toEqual({
      detected: true,
      category: 'two_factor',
      url: 'https://web.example.invalid/two_step_verification/two_factor/',
    });
    expect(
      detectCheckpointFromUrl('https://web.example.invalid/custom/lock-gate', [
        { patterns: ['/custom/lock-gate'], category: 'identity_lock' },
      ]),
    ).toMatchObject({ detected: true, category: 'identity_lock' });

    const page: PageDriver = {
      url: () => 'https://web.example.invalid/feed',
      evaluate: async <T>() => true as T,
      cookies: async () => [{ name: 'session_uid', value: '10001' }],
      isVisible: async (selector) => selector === 'div[aria-posinset]',
    };
    await expect(inspectPageCheckpoint(page)).resolves.toMatchObject({
      detected: false,
      category: 'none',
    });
    await expect(isSessionAuthenticated(page, { userId: '10001' })).resolves.toBe(true);
    await expect(isSessionAuthenticated(page, { userId: '99999' })).resolves.toBe(false);

    const seenSelectors: string[] = [];
    const strictPage: PageDriver = {
      url: () => 'https://web.example.invalid/feed',
      evaluate: async <T>() => true as T,
      cookies: async () => [{ name: 'session_uid', value: '100"1[x]' }],
      isVisible: async (selector) => {
        seenSelectors.push(selector);
        return false;
      },
    };
    await expect(isSessionAuthenticated(strictPage, { userId: '100"1[x]' })).resolves.toBe(false);
    expect(seenSelectors.every((s) => !s.includes('100"1[x]'))).toBe(true);
  });

  it('clears scraping warning via OperationRegistry auth.clearScrapingWarning', async () => {
    const registry = await buildAuthRegistry();
    const session = new SessionStore({
      cookies: 'session_uid=10001',
      fetcher: async () => ({ tokens: { csrfToken: 'csrf-1', lsdToken: 'lsd-1' } }),
    });
    const transport: TransportAdapter = {
      name: 'http',
      send: async (request) => {
        expect(request.operationKey).toBe('auth.clearScrapingWarning');
        expect(request.docId).toBe('1000000000001001');
        return { status: 200, body: JSON.stringify({ data: { scraping_warning_clear: { success: true } } }) };
      },
    };
    const executor = new GraphExecutor({ registry, session, httpTransport: transport });
    const res = await verifyScrapingWarning({ executor });
    expect(res.cleared).toBe(true);
  });

  it('probes single and batch UIDs via HttpTransport.requestRaw', async () => {
    const adapter = vi.fn<AxiosAdapter>(async (config) => {
      if (config.url?.includes('/10001/')) {
        return { status: 200, statusText: 'OK', headers: {}, config, data: { data: { height: 200, width: 200 } } };
      }
      return { status: 404, statusText: 'Not Found', headers: {}, config, data: { error: { message: 'not found' } } };
    });
    const http = new HttpTransport({ axiosInstance: axios.create({ adapter }), maxRetries: 0 });

    const single = await checkLiveUid({ executor: { execute: async () => { throw new Error('unused'); } }, http }, '10001');
    expect(single).toEqual({ uid: '10001', live: true, status: 200 });

    const batch = await checkLiveUids(
      { executor: { execute: async () => { throw new Error('unused'); } }, http },
      ['10001', '20002'],
      { concurrency: 2 },
    );
    expect(batch).toEqual([
      { uid: '10001', live: true, status: 200 },
      { uid: '20002', live: false, status: 404 },
    ]);
  });
});

describe('domains/auth login state machine', () => {
  it('throws clear MetaGraphError(validation) when PageDriver or required optional methods are missing', async () => {
    const stubExecutor = { execute: async () => { throw new Error('unused'); } };
    await expect(
      loginWithCookies({ executor: stubExecutor }, { credentials: { cookies: 'session_uid=1' } }),
    ).rejects.toMatchObject({ category: 'validation' });

    const minimalPage: PageDriver = {
      evaluate: async <T>() => false as T,
      cookies: async () => [],
    };
    await expect(
      loginWithCookies({ executor: stubExecutor, page: minimalPage }, { credentials: { cookies: 'session_uid=1' } }),
    ).rejects.toMatchObject({ category: 'validation', message: expect.stringContaining('setCookies') });

    await expect(
      loginWithCredentials(
        { executor: stubExecutor, page: minimalPage },
        { credentials: { username: 'user@example.invalid', password: 'secret' } },
      ),
    ).rejects.toMatchObject({ category: 'validation', message: expect.stringContaining('goto') });
  });

  it('logs in via cookies, syncs SessionStore, and handles cookies_then_credentials fallback with local 2FA', async () => {
    const stubExecutor = { execute: async () => { throw new Error('unused'); } };
    let currentUrl = 'https://web.example.invalid/login';
    let step = 0;
    let currentCookies: Array<{ name: string; value: string; domain?: string; path?: string }> = [];
    const filled: Record<string, string> = {};
    const clicked: string[] = [];

    const page: PageDriver = {
      url: () => currentUrl,
      evaluate: async <T>() => false as T,
      cookies: async () => currentCookies,
      setCookies: async (cookies) => {
        currentCookies = cookies.map((c) => ({ ...c }));
      },
      goto: async (url) => {
        currentUrl = url;
      },
      reload: async () => {
        if (currentCookies.some((c) => c.name === 'session_secret' && c.value === 'valid')) {
          currentUrl = 'https://web.example.invalid/home';
        }
      },
      isVisible: async (selector) => {
        if (currentUrl.includes('/home')) return selector === 'div[aria-posinset]';
        if (step === 0) return selector === 'input[name="email"]' || selector === 'input[name="pass"]' || selector === 'button[type="submit"]';
        if (step === 1) return selector === '#approvals_code' || selector === 'button[type="submit"]';
        return false;
      },
      fill: async (selector, value) => {
        filled[selector] = value;
      },
      click: async (selector) => {
        clicked.push(selector);
        if (step === 0) {
          step = 1;
          currentUrl = 'https://web.example.invalid/two_step_verification/two_factor';
        } else if (step === 1) {
          step = 2;
          currentCookies = [{ name: 'session_uid', value: '10001' }];
          currentUrl = 'https://web.example.invalid/home';
        }
      },
      press: async () => undefined,
    };

    const session = new SessionStore({ cookies: '' , allowCookieBootstrap: true });
    const cookieLogin = await loginWithCookies(
      { executor: stubExecutor, page, session },
      { credentials: { cookies: 'session_secret=valid', username: '10001' }, stepDelayMs: 0 },
    );
    expect(cookieLogin.authenticated).toBe(true);
    expect(cookieLogin.status).toBe('authenticated');
    expect(session.getUserId()).toBe('10001');

    // Reset and test cookies_then_credentials falling back to credentials + TOTP
    currentUrl = 'https://web.example.invalid/login';
    currentCookies = [];
    const session2 = new SessionStore({ cookies: '', allowCookieBootstrap: true });
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    const result = await startLogin(
      { executor: stubExecutor, page, session: session2 },
      {
        mode: 'cookies_then_credentials',
        stepDelayMs: 0,
        credentials: {
          cookies: 'session_secret=expired',
          username: '10001',
          password: 'pw',
          twoFactorSecret: secret,
        },
      },
    );

    expect(result.authenticated).toBe(true);
    expect(filled['input[name="email"]']).toBe('10001');
    expect(filled['input[name="pass"]']).toBe('pw');
    expect(filled['#approvals_code']).toMatch(/^\d{6}$/);
    expect(clicked.length).toBeGreaterThanOrEqual(2);
    expect(session2.getUserId()).toBe('10001');
  });

  it('resolves email verification code and captcha challenges via injected drivers', async () => {
    const stubExecutor = { execute: async () => { throw new Error('unused'); } };
    let currentUrl = 'https://web.example.invalid/auth_platform/codesubmit';
    let authed = false;
    const filled: Record<string, string> = {};

    const page: PageDriver = {
      url: () => currentUrl,
      evaluate: async <T>() => false as T,
      cookies: async () => (authed ? [{ name: 'session_uid', value: '777' }] : []),
      goto: async (url) => { currentUrl = url; },
      isVisible: async (selector) => {
        if (authed) return selector === 'div[aria-posinset]';
        if (currentUrl.includes('codesubmit')) return selector === 'form input[name="email"]' || selector === 'button[type="submit"]';
        if (currentUrl.includes('authentication')) {
          return selector === 'img[src*="/captcha/"]' || selector === 'input[name="captcha_response"]' || selector === 'button[type="submit"]';
        }
        return false;
      },
      fill: async (selector, value) => {
        filled[selector] = value;
      },
      click: async () => {
        if (currentUrl.includes('codesubmit')) {
          currentUrl = 'https://web.example.invalid/two_step_verification/authentication';
        } else {
          authed = true;
          currentUrl = 'https://web.example.invalid/home';
        }
      },
      press: async () => undefined,
    };

    const res = await loginWithCredentials(
      {
        executor: stubExecutor,
        page,
        mailInbox: {
          waitForMessage: async () => ({
            from: 'security@example.invalid',
            subject: 'Security code',
            body: 'Your verification code is 849201',
            receivedAt: Date.now(),
          }),
        },
        captchaSolver: {
          solve: async () => 'SOLVED-TXT',
        },
      },
      {
        credentials: { username: '777', password: 'pw' },
        stepDelayMs: 0,
      },
    );

    expect(res.authenticated).toBe(true);
    expect(filled['form input[name="email"]']).toBe('849201');
    expect(filled['input[name="captcha_response"]']).toBe('SOLVED-TXT');
  });
});
