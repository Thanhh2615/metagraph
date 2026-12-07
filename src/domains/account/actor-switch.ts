import { isCheckpointSignal, MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../core/protocol/wire-profile.js';
import type { DomainContext } from '../_shared/context.js';
import { requirePositiveId, toExecuteOptions } from '../_shared/context.js';
import type { SwitchActorOptions, SwitchActorResult } from './types.js';

function isAbortedError(error: unknown): boolean {
  return error instanceof MetaGraphError && error.category === 'aborted';
}

async function tryGraphqlSwitch(
  ctx: DomainContext,
  targetActorId: string,
  options: SwitchActorOptions,
): Promise<boolean> {
  try {
    const res = await ctx.executor.execute<unknown>(
      'account.switchProfile',
      { profile_id: targetActorId },
      toExecuteOptions(options),
    );
    return res.data !== undefined && res.raw.errors.length === 0;
  } catch (error: unknown) {
    if (isAbortedError(error)) throw error;
    return false;
  }
}

function readLocationHeader(headers: Readonly<Record<string, string | readonly string[] | undefined>> | undefined): string | undefined {
  const loc = headers?.['location'];
  return typeof loc === 'string' ? loc : Array.isArray(loc) && typeof loc[0] === 'string' ? loc[0] : undefined;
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
    if (raw.status >= 300 && isAuthOrCheckpointRedirect(readLocationHeader(raw.headers) ?? raw.finalUrl)) return false;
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
  const targetUrl = `${profile.origins.web}${profile.paths.pageSwitchFallback}?page_id=${encodeURIComponent(targetActorId)}`;
  await ctx.page.goto(targetUrl, options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined);
  return true;
}

/** Switches active actor context via GraphQL mutation, REST controller fallback, or optional browser navigation. */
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
