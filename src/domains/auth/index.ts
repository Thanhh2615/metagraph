import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import {
  applyCookiesToPage,
  formatCookieHeader,
  getPageCookieString,
  parseCookieString,
  resolveDefaultCookieDomain,
} from './cookies.js';
import { loginWithCookies, loginWithCredentials, startLogin } from './login.js';
import {
  checkLiveUid,
  checkLiveUids,
  detectCheckpointFromUrl,
  inspectPageCheckpoint,
  isSessionAuthenticated,
  readDetailErrorContext,
  resolvePageUrl,
  verifyScrapingWarning,
} from './session-check.js';
import { generateTwoFactorCode, getTwoFactorCode, normalizeTwoFactorSecret } from './two-factor.js';
import type {
  CheckLiveUidsOptions,
  LiveCheckResult,
  LoginFlowOptions,
  LoginResult,
  VerifyScrapingWarningResult,
} from './types.js';

export * from './types.js';
export * from './cookies.js';
export * from './two-factor.js';
export * from './session-check.js';
export * from './login.js';

/** Bound auth domain facade exposed on `MetaGraphClient.domains.auth`. */
export interface AuthDomain {
  resolveDefaultCookieDomain: typeof resolveDefaultCookieDomain;
  parseCookieString: typeof parseCookieString;
  formatCookieHeader: typeof formatCookieHeader;
  getPageCookieString: typeof getPageCookieString;
  applyCookiesToPage: typeof applyCookiesToPage;
  normalizeTwoFactorSecret: typeof normalizeTwoFactorSecret;
  generateTwoFactorCode: typeof generateTwoFactorCode;
  getTwoFactorCode: typeof getTwoFactorCode;
  detectCheckpointFromUrl: typeof detectCheckpointFromUrl;
  resolvePageUrl: typeof resolvePageUrl;
  inspectPageCheckpoint: typeof inspectPageCheckpoint;
  isSessionAuthenticated: typeof isSessionAuthenticated;
  readDetailErrorContext: typeof readDetailErrorContext;
  verifyScrapingWarning(options?: DomainCallOptions): Promise<VerifyScrapingWarningResult>;
  checkLiveUid(uid: string, options?: CheckLiveUidsOptions): Promise<LiveCheckResult>;
  checkLiveUids(uids: readonly string[], options?: CheckLiveUidsOptions): Promise<LiveCheckResult[]>;
  loginWithCookies(options?: LoginFlowOptions): Promise<LoginResult>;
  loginWithCredentials(options?: LoginFlowOptions): Promise<LoginResult>;
  startLogin(options?: LoginFlowOptions): Promise<LoginResult>;
}

/** Creates a `DomainContext`-bound `AuthDomain` instance. */
export function createAuthDomain(ctx: DomainContext): AuthDomain {
  const defaultProfile = ctx.profile;
  return {
    resolveDefaultCookieDomain: (profile) => resolveDefaultCookieDomain(profile ?? defaultProfile),
    parseCookieString: (options, profile) => parseCookieString(options, profile ?? defaultProfile),
    formatCookieHeader,
    getPageCookieString,
    applyCookiesToPage: (page, cookies, options) =>
      applyCookiesToPage(
        page,
        cookies,
        defaultProfile !== undefined && options?.profile === undefined
          ? { ...options, profile: defaultProfile }
          : options,
      ),
    normalizeTwoFactorSecret,
    generateTwoFactorCode,
    getTwoFactorCode,
    detectCheckpointFromUrl,
    resolvePageUrl,
    inspectPageCheckpoint,
    isSessionAuthenticated: (page, options) =>
      isSessionAuthenticated(
        page,
        defaultProfile !== undefined && options?.profile === undefined
          ? { ...options, profile: defaultProfile }
          : options,
      ),
    readDetailErrorContext,
    verifyScrapingWarning: (options) => verifyScrapingWarning(ctx, options),
    checkLiveUid: (uid, options) => checkLiveUid(ctx, uid, options),
    checkLiveUids: (uids, options) => checkLiveUids(ctx, uids, options),
    loginWithCookies: (options) => loginWithCookies(ctx, options),
    loginWithCredentials: (options) => loginWithCredentials(ctx, options),
    startLogin: (options) => startLogin(ctx, options),
  };
}
