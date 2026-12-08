import { isCheckpointSignal, MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../../core/protocol/wire-profile.js';
import type { PageCookie } from '../../core/session/cookie-jar.js';
import type { DomainContext } from '../_shared/context.js';
import { readLocationHeader, requirePositiveId, toExecuteOptions } from '../_shared/context.js';
import type { SwitchActorOptions, SwitchActorResult } from './types.js';

function isAbortedError(error: unknown): boolean {
  return error instanceof MetaGraphError && error.category === 'aborted';
}

async function tryGraphqlSwitch(
  ctx: DomainContext,
  targetActorId: string,
  options: SwitchActorOptions,
): Promise<boolean> {
  const opKey = options.operationKey?.trim() || 'account.switchProfile';
  try {
    const res = await ctx.executor.execute<unknown>(
      opKey,
      { profile_id: targetActorId },
      toExecuteOptions(options),
    );
    return res.data !== undefined && res.raw.errors.length === 0;
  } catch (error: unknown) {
    if (isAbortedError(error)) throw error;
    return false;
  }
}

function isAuthOrCheckpointRedirect(locationOrUrl: string | undefined): boolean {
  if (locationOrUrl === undefined || locationOrUrl.length === 0) return false;
  return isCheckpointSignal(locationOrUrl) || /\/login\b/i.test(locationOrUrl);
}

async function tryRestSwitch(
  ctx: DomainContext,
  targetActorId: string,
  options: SwitchActorOptions,
): Promise<boolean> {
  if (options.useRestFallback === false || ctx.http === undefined || ctx.session === undefined) return false;
  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const context = await ctx.session.ensureContext({
    channel: 'web',
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  const origin = profile.origins.web;
  const body = new URLSearchParams({
    profile_id: targetActorId,
    referrer: options.referrer ?? `${origin}/`,
    ...(context.tokens.csrfToken ? { [profile.formKeys.csrfToken]: context.tokens.csrfToken } : {}),
  }).toString();

  try {
    const raw = await ctx.http.requestRaw({
      method: 'POST',
      url: `${origin}${profile.paths.switchProfile}`,
      body,
      maxRedirects: 0,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': profile.headers.userAgent,
        ...(context.cookieHeader ? { Cookie: context.cookieHeader } : {}),
      },
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    if (raw.status < 200 || raw.status >= 400) return false;
    if (raw.status >= 300 && isAuthOrCheckpointRedirect(readLocationHeader(raw.headers) ?? raw.finalUrl)) {
      return false;
    }
    if (isAuthOrCheckpointRedirect(raw.finalUrl)) return false;
    const setCookie = raw.headers?.['set-cookie'];
    if (typeof setCookie === 'string') ctx.session.mergeSetCookieHeaders([setCookie]);
    else if (Array.isArray(setCookie)) ctx.session.mergeSetCookieHeaders(setCookie);
    return true;
  } catch (error: unknown) {
    if (isAbortedError(error)) throw error;
    return false;
  }
}

function readActorFromCookies(cookies: readonly PageCookie[], profile: WireProfile): string | undefined {
  const actorCookie = cookies.find((c) => c.name === profile.cookies.activeActorId)?.value.trim();
  if (actorCookie !== undefined && actorCookie.length > 0) return actorCookie;
  const userCookie = cookies.find((c) => c.name === profile.cookies.userId)?.value.trim();
  return userCookie !== undefined && userCookie.length > 0 ? userCookie : undefined;
}

function isOnSwitchFallbackRoute(currentUrl: string, fallbackPath: string): boolean {
  if (currentUrl.length === 0) return false;
  const normalizedFallback = fallbackPath.replace(/\/+$/, '');
  if (normalizedFallback.length === 0) return false;
  try {
    const pathname = new URL(currentUrl).pathname.replace(/\/+$/, '');
    return pathname === normalizedFallback || pathname.startsWith(`${normalizedFallback}/`);
  } catch {
    return currentUrl.includes(normalizedFallback);
  }
}

async function readPageUrlSafe(ctx: DomainContext): Promise<string> {
  if (typeof ctx.page?.url !== 'function') return '';
  try {
    return String(await ctx.page.url());
  } catch {
    return '';
  }
}

async function syncAndCheckBrowserActor(
  ctx: DomainContext,
  profile: WireProfile,
  targetActorId: string,
): Promise<boolean> {
  if (ctx.page === undefined) return false;
  const cookies = await ctx.page.cookies();
  if (cookies.length > 0) ctx.session?.updateCookies(cookies);
  return readActorFromCookies(cookies, profile) === targetActorId;
}

async function tryBrowserNavigationSwitch(
  ctx: DomainContext,
  targetActorId: string,
  options: SwitchActorOptions,
): Promise<boolean> {
  if (options.useBrowserFallback !== true) return false;
  if (ctx.page === undefined || typeof ctx.page.goto !== 'function') {
    throw new MetaGraphError({
      category: 'validation',
      message: 'PageDriver.goto is required when useBrowserFallback is enabled in switchActor',
    });
  }
  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const navOpts = options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined;
  const targetUrl = `${profile.origins.web}${profile.paths.pageSwitchFallback}?page_id=${encodeURIComponent(targetActorId)}`;
  await ctx.page.goto(targetUrl, navOpts);

  const intermediateUrl = await readPageUrlSafe(ctx);
  if (isAuthOrCheckpointRedirect(intermediateUrl)) return false;

  const stuckOnSwitchRoute = isOnSwitchFallbackRoute(intermediateUrl, profile.paths.pageSwitchFallback);
  if (!stuckOnSwitchRoute && (await syncAndCheckBrowserActor(ctx, profile, targetActorId))) {
    return true;
  }

  // Exit the switch interstitial route and re-verify active actor cookies on the main origin.
  await ctx.page.goto(`${profile.origins.web}/`, navOpts);
  const finalUrl = await readPageUrlSafe(ctx);
  if (isAuthOrCheckpointRedirect(finalUrl)) return false;
  return syncAndCheckBrowserActor(ctx, profile, targetActorId);
}

/** Switches active actor context via GraphQL mutation, REST controller fallback, or verified browser navigation. */
export async function switchActor(
  ctx: DomainContext,
  options: SwitchActorOptions,
): Promise<SwitchActorResult> {
  if (options.signal?.aborted) {
    throw new MetaGraphError({ category: 'aborted', message: 'Actor switch aborted' });
  }
  const targetActorId = requirePositiveId(options.targetActorId, 'targetActorId');
  if (ctx.session?.getActiveActorId() === targetActorId) {
    return { switched: true, activeActorId: targetActorId, method: 'already_active' };
  }

  if (await tryGraphqlSwitch(ctx, targetActorId, options)) {
    ctx.session?.setActorId(targetActorId);
    return { switched: true, activeActorId: targetActorId, method: 'graphql' };
  }
  if (await tryRestSwitch(ctx, targetActorId, options)) {
    ctx.session?.setActorId(targetActorId);
    return { switched: true, activeActorId: targetActorId, method: 'rest' };
  }
  if (await tryBrowserNavigationSwitch(ctx, targetActorId, options)) {
    ctx.session?.setActorId(targetActorId);
    return { switched: true, activeActorId: targetActorId, method: 'browser_navigation' };
  }

  throw new MetaGraphError({
    category: 'upstream',
    message: `Failed to switch active actor to '${targetActorId}'`,
  });
}
