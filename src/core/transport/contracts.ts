import type {
  BrowserDispatchStrategy,
  OperationChannel,
  OperationKind,
} from '../../registry/types.js';
import type { RawWireResponse } from '../protocol/response-parser.js';
import type { PageCookie } from '../session/cookie-jar.js';
import type { SessionContext } from '../session/session-store.js';

export type { PageCookie };

/** Minimal browser page driver interface decouples the SDK from Playwright/Electron/CDP. */
export interface PageDriver {
  /**
   * Evaluates a standalone parenthesized JS function expression (`(async function (...args) { ... })`
   * or `(function () { ... })`) inside the browser page and invokes it with spread `args`
   * (e.g., Playwright/Puppeteer/CDP function evaluation or ``new Function(`return (${script});`)()(...args)``).
   */
  evaluate<T, A extends readonly unknown[] = readonly unknown[]>(
    script: string,
    args?: A,
  ): Promise<T>;
  cookies(urls?: readonly string[]): Promise<readonly PageCookie[]>;
  goto?(url: string, options?: { readonly timeoutMs?: number }): Promise<void>;
  url?(): string | Promise<string>;
  setCookies?(cookies: readonly PageCookie[]): Promise<void>;
  clearCookies?(): Promise<void>;
  reload?(options?: { readonly timeoutMs?: number }): Promise<void>;
  click?(selector: string, options?: { readonly timeoutMs?: number }): Promise<void>;
  fill?(selector: string, value: string, options?: { readonly timeoutMs?: number }): Promise<void>;
  press?(selector: string, key: string, options?: { readonly timeoutMs?: number }): Promise<void>;
  isVisible?(selector: string, options?: { readonly timeoutMs?: number }): Promise<boolean>;
}

/** Structured logger interface injected by host applications. */
export interface Logger {
  debug(message: string, meta?: Readonly<Record<string, unknown>>): void;
  info(message: string, meta?: Readonly<Record<string, unknown>>): void;
  warn(message: string, meta?: Readonly<Record<string, unknown>>): void;
  error(message: string, meta?: Readonly<Record<string, unknown>>): void;
}

const noop = (): void => {};

/** Silent default logger used when the caller does not provide a `Logger`. */
export const NOOP_LOGGER: Logger = {
  debug: noop,
  info: noop,
  warn: noop,
  error: noop,
};

/** Email message payload returned by an optional `MailInbox` challenge driver. */
export interface MailMessage {
  readonly from: string;
  readonly subject: string;
  readonly body: string;
  readonly receivedAt: number;
}

/** Optional mailbox driver for automated verification code retrieval. */
export interface MailInbox {
  waitForMessage(filter: {
    readonly senderPattern?: RegExp;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<MailMessage | null>;
}

/** Allocated temporary phone number handle returned by `PhoneVerifier`. */
export interface PhoneNumberAllocation {
  readonly requestId: string;
  readonly phoneNumber: string;
  readonly countryCode?: string;
  readonly expiresAt?: number;
}

/** Optional SMS verification driver for automated phone challenge flows. */
export interface PhoneVerifier {
  requestNumber(options?: {
    readonly countryCode?: string;
    readonly signal?: AbortSignal;
  }): Promise<PhoneNumberAllocation>;
  waitForCode(filter: {
    readonly requestId: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<string | null>;
  release?(requestId: string): Promise<void>;
}

/** Captcha challenge payload passed to an optional `CaptchaSolver`. */
export interface CaptchaChallenge {
  readonly type: 'image' | 'audio' | 'turnstile' | 'recaptcha' | 'hcaptcha' | 'unknown';
  readonly imageBytes?: Uint8Array;
  readonly imageUrl?: string;
  readonly siteKey?: string;
  readonly pageUrl?: string;
  readonly prompt?: string;
}

/** Optional captcha solver interface injected by host applications. */
export interface CaptchaSolver {
  solve(
    challenge: CaptchaChallenge,
    options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
  ): Promise<string | null>;
}

/** Outbound HTTP/HTTPS/SOCKS proxy settings with strict TLS verification by default. */
export interface ProxyConfig {
  readonly url: string;
  readonly username?: string;
  readonly password?: string;
  readonly insecureTls?: boolean;
  readonly forceIpv4?: boolean;
}

/** Transport routing preference for operation execution. */
export type TransportMode = 'http' | 'browser' | 'auto';

/** Transport-ready GraphQL/Relay dispatch descriptor. */
export interface GraphRequest {
  readonly operationKey: string;
  readonly friendlyName: string;
  readonly kind: OperationKind;
  readonly docId?: string;
  readonly clientDocId?: string;
  readonly channel: OperationChannel;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly browserStrategy?: BrowserDispatchStrategy;
  readonly callerClass?: string;
  readonly analyticsTags?: readonly string[];
  readonly businessId?: string;
  readonly compress?: boolean;
  readonly timeoutMs?: number;
  readonly extraHeaders?: Readonly<Record<string, string>>;
}

/** Common wire dispatch contract implemented by `HttpTransport` and `BrowserTransport`. */
export interface TransportAdapter {
  readonly name: 'http' | 'browser';
  send(
    request: GraphRequest,
    context: SessionContext,
    signal?: AbortSignal,
  ): Promise<RawWireResponse>;
}
