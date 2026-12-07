import type { PageCookie } from '../../core/session/cookie-jar.js';
import type { PageDriver } from '../../core/transport/contracts.js';
import type { WireProfile } from '../../core/protocol/wire-profile.js';

/** Options for parsing raw semicolon-delimited cookie strings into `PageCookie` entries. */
export interface ParseCookieStringOptions {
  readonly cookieString: string;
  readonly userId?: string;
  readonly domain?: string;
  readonly path?: string;
}

/** Options for reading and serializing cookies from a `PageDriver`. */
export interface GetCookieStringOptions {
  readonly page: PageDriver;
  readonly urls?: readonly string[];
  readonly domain?: string;
  readonly profile?: WireProfile;
}

/** Options for applying cookies onto a `PageDriver`. */
export interface ApplyCookiesOptions {
  readonly userId?: string;
  readonly domain?: string;
  readonly path?: string;
  readonly reload?: boolean;
  readonly timeoutMs?: number;
  readonly profile?: WireProfile;
}

/** Local RFC 6238 TOTP generation output including remaining validity window. */
export interface TotpGenerationResult {
  readonly code: string;
  readonly periodSeconds: number;
  readonly digits: number;
  readonly remainingSeconds: number;
}

/** Neutral checkpoint classification categories detected during session checks and login flows. */
export type CheckpointCategory =
  | 'none'
  | 'identity_lock'
  | 'appeal_review'
  | 'login_approval'
  | 'unrecognized_device'
  | 'disabled'
  | 'invalid_credentials'
  | 'save_device'
  | 'remember_browser'
  | 'verification_code'
  | 'two_factor'
  | 'captcha_challenge'
  | 'scraping_warning'
  | 'consent_required'
  | 'unknown_checkpoint';

/** Pattern rule mapping URL substrings to neutral `CheckpointCategory` states. */
export interface CheckpointPatternRule {
  readonly patterns: readonly string[];
  readonly category: CheckpointCategory;
}

/** Outcome returned when inspecting a URL or page for checkpoint gates. */
export interface CheckpointDetectionResult {
  readonly detected: boolean;
  readonly category: CheckpointCategory;
  readonly url?: string;
  readonly detail?: string;
}

/** Per-UID liveness probe outcome returned by `checkLiveUid` / `checkLiveUids`. */
export interface LiveCheckResult {
  readonly uid: string;
  readonly live: boolean;
  readonly status?: number;
  readonly reason?: string;
}

/** Options controlling `checkLiveUid` and `checkLiveUids` HTTP requests. */
export interface CheckLiveUidsOptions {
  readonly concurrency?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly profile?: WireProfile;
  readonly pathTemplate?: string;
}

/** Outcome returned by `verifyScrapingWarning`. */
export interface VerifyScrapingWarningResult {
  readonly cleared: boolean;
  readonly raw: unknown;
}

/** Authentication mode accepted by `startLogin`. */
export type LoginMode = 'cookies' | 'credentials' | 'cookies_then_credentials';

/** Credential material supplied to cookie or interactive credential login flows. */
export interface AuthCredentials {
  readonly username?: string;
  readonly password?: string;
  readonly twoFactorSecret?: string;
  readonly email?: string;
  readonly cookies?: string | readonly PageCookie[];
}

/** Overridable CSS selector groups used by the browser credential login state machine. */
export interface LoginSelectors {
  readonly loggedIn: readonly string[];
  readonly usernameInputs: readonly string[];
  readonly passwordInputs: readonly string[];
  readonly submitButtons: readonly string[];
  readonly twoFactorInputs: readonly string[];
  readonly emailCodeInputs: readonly string[];
  readonly continueButtons: readonly string[];
  readonly errorContainers: readonly string[];
  readonly captchaImages: readonly string[];
  readonly consentAcceptButtons: readonly string[];
}

/** Options controlling `loginWithCookies`, `loginWithCredentials`, and `startLogin`. */
export interface LoginFlowOptions {
  readonly mode?: LoginMode;
  readonly credentials?: AuthCredentials;
  readonly maxSteps?: number;
  readonly timeoutMs?: number;
  readonly stepDelayMs?: number;
  readonly codeTimeoutMs?: number;
  readonly autoClearPrompts?: boolean;
  readonly selectors?: Partial<LoginSelectors>;
  readonly checkpointRules?: readonly CheckpointPatternRule[];
  readonly signal?: AbortSignal;
}

/** Terminal outcome status of a login workflow. */
export type LoginStatus = 'authenticated' | 'checkpoint' | 'invalid_credentials' | 'failed';

/** Structured result returned by `loginWithCookies`, `loginWithCredentials`, and `startLogin`. */
export interface LoginResult {
  readonly status: LoginStatus;
  readonly authenticated: boolean;
  readonly checkpoint: CheckpointCategory;
  readonly userId?: string;
  readonly cookies?: readonly PageCookie[];
  readonly stepsExecuted: number;
  readonly reason?: string;
}
