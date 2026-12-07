import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../../core/protocol/wire-profile.js';
import { CookieJar, type PageCookie } from '../../core/session/cookie-jar.js';
import type { PageDriver } from '../../core/transport/contracts.js';
import { isForbiddenKey } from '../../core/utils/guard.js';
import { requireNonEmpty } from '../_shared/context.js';
import type { ApplyCookiesOptions, GetCookieStringOptions, ParseCookieStringOptions } from './types.js';

/** Derives a default dot-prefixed root cookie domain from `profile.origins.web`. */
export function resolveDefaultCookieDomain(profile: WireProfile = DEFAULT_WIRE_PROFILE): string {
  try {
    const hostname = new URL(profile.origins.web).hostname.toLowerCase();
    const parts = hostname.split('.').filter(Boolean);
    if (parts.length >= 2) {
      return `.${parts.slice(-2).join('.')}`;
    }
    return hostname.length > 0 ? hostname : '.example.invalid';
  } catch {
    return '.example.invalid';
  }
}

function parseSingleCookieEntry(rawEntry: string, defaultDomain: string, defaultPath: string): PageCookie | undefined {
  const trimmed = rawEntry.trim();
  if (trimmed.length === 0) return undefined;
  const segments = trimmed.split('|');
  const eqIndex = (segments[0] ?? '').indexOf('=');
  if (eqIndex <= 0) return undefined;
  const name = (segments[0] ?? '').slice(0, eqIndex).trim();
  const value = (segments[0] ?? '').slice(eqIndex + 1).trim();
  if (name.length === 0 || value.length === 0 || isForbiddenKey(name)) return undefined;
  const domainSegment = segments[1]?.trim();
  const pathSegment = segments[2]?.trim();
  return {
    name,
    value,
    domain: domainSegment && domainSegment.length > 0 ? domainSegment : defaultDomain,
    path: pathSegment && pathSegment.length > 0 ? pathSegment : defaultPath,
  };
}

/** Parses a semicolon-delimited cookie string into `PageCookie[]` sorted by name, injecting `userId` if absent. */
export function parseCookieString(
  options: ParseCookieStringOptions,
  profile: WireProfile = DEFAULT_WIRE_PROFILE,
): PageCookie[] {
  const rawString = requireNonEmpty(options.cookieString, 'cookieString');
  const defaultDomain = options.domain?.trim() || resolveDefaultCookieDomain(profile);
  const defaultPath = options.path?.trim() || '/';
  const jar = new CookieJar();
  const parsedList: PageCookie[] = [];

  for (const segment of rawString.split(';')) {
    const cookie = parseSingleCookieEntry(segment, defaultDomain, defaultPath);
    if (cookie !== undefined) parsedList.push(cookie);
  }
  jar.mergeCookies(parsedList);

  const userCookieKey = profile.cookies.userId;
  const trimmedUserId = options.userId?.trim();
  if (trimmedUserId && !jar.get(userCookieKey)) {
    jar.mergeCookies([{ name: userCookieKey, value: trimmedUserId, domain: defaultDomain, path: defaultPath }]);
  }
  return jar.toArray();
}

/** Serializes `PageCookie[]` into a deterministic `Cookie` header string, optionally filtered by `domainFilter`. */
export function formatCookieHeader(cookies: readonly PageCookie[], domainFilter?: string): string {
  const filtered = domainFilter === undefined
    ? cookies
    : cookies.filter((cookie) => cookie.domain === domainFilter);
  const jar = CookieJar.fromInput(filtered);
  return jar.toHeaderString();
}

/** Reads cookies from `PageDriver` and formats them as a `Cookie` header string. */
export async function getPageCookieString(options: GetCookieStringOptions): Promise<string> {
  const cookies = await options.page.cookies(options.urls);
  return formatCookieHeader(cookies, options.domain);
}

/** Applies raw or structured cookies to a `PageDriver`, throwing `MetaGraphError('validation')` when capabilities are missing. */
export async function applyCookiesToPage(
  page: PageDriver,
  cookies: string | readonly PageCookie[],
  options?: ApplyCookiesOptions,
): Promise<readonly PageCookie[]> {
  if (typeof page.setCookies !== 'function') {
    throw new MetaGraphError({
      category: 'validation',
      message: 'PageDriver.setCookies is required to apply cookies',
    });
  }
  const profile = options?.profile ?? DEFAULT_WIRE_PROFILE;
  const normalized = typeof cookies === 'string'
    ? parseCookieString(
        {
          cookieString: cookies,
          ...(options?.userId !== undefined ? { userId: options.userId } : {}),
          ...(options?.domain !== undefined ? { domain: options.domain } : {}),
          ...(options?.path !== undefined ? { path: options.path } : {}),
        },
        profile,
      )
    : CookieJar.fromInput(cookies).toArray();

  if (normalized.length === 0) {
    throw new MetaGraphError({ category: 'validation', message: 'No valid cookies supplied to applyCookiesToPage' });
  }
  await page.setCookies(normalized);
  if (options?.reload === true) {
    if (typeof page.reload !== 'function') {
      throw new MetaGraphError({
        category: 'validation',
        message: 'PageDriver.reload is required when reload option is enabled',
      });
    }
    await page.reload(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined);
  }
  return normalized;
}
