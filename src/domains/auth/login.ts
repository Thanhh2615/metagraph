import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../../core/protocol/wire-profile.js';
import type { PageCookie } from '../../core/session/cookie-jar.js';
import type { PageDriver } from '../../core/transport/contracts.js';
import { type DomainContext, requireNonEmpty, sleepAbortable } from '../_shared/context.js';
import { applyCookiesToPage } from './cookies.js';
import { inspectPageCheckpoint, isSessionAuthenticated, resolvePageUrl } from './session-check.js';
import { generateTwoFactorCode } from './two-factor.js';
import type { CheckpointCategory, LoginFlowOptions, LoginResult, LoginSelectors } from './types.js';

const DEFAULT_MAX_STEPS = 12;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_CODE_TIMEOUT_MS = 30_000;
const CODE_PATTERN = /\b(\d{6,8})\b/;

const DEFAULT_SELECTORS: LoginSelectors = {
  loggedIn: ['div[aria-posinset]', 'div[role="region"] a[role="link"] image'],
  usernameInputs: ['input[name="email"]', '#m_login_email'],
  passwordInputs: ['input[name="pass"]', '#m_login_password', '[role="presentation"] input[name="pass"]'],
  submitButtons: ['button[name="login"]', 'button[type="submit"]', 'div[role="button"][data-anchor-id="replay"]'],
  twoFactorInputs: ['#approvals_code', 'form[action] input[type="text"][aria-invalid][autocomplete]'],
  emailCodeInputs: ['div[role="main"] form input[name="email"]', 'form input[name="email"]', '#recovery_code_entry'],
  continueButtons: ['#checkpointSubmitButton', '#qf_skip_dialog_skip_link', 'form[action="/checkpoint/"] button'],
  errorContainers: ['#error_box'],
  captchaImages: ['img[src*="/captcha/"]'],
  consentAcceptButtons: ['button[data-cookiebanner="accept_button"]'],
};

const TERMINAL_CHECKPOINTS: ReadonlySet<CheckpointCategory> = new Set([
  'identity_lock', 'appeal_review', 'login_approval', 'unrecognized_device',
  'disabled', 'invalid_credentials', 'unknown_checkpoint',
]);

function mergeSelectors(partial?: Partial<LoginSelectors>): LoginSelectors {
  return partial === undefined ? DEFAULT_SELECTORS : { ...DEFAULT_SELECTORS, ...partial };
}

function requirePage(ctx: DomainContext, action: string): PageDriver {
  if (ctx.page !== undefined) return ctx.page;
  throw new MetaGraphError({ category: 'validation', message: `PageDriver is required for ${action}` });
}

type OptionalPageMethod = 'goto' | 'setCookies' | 'reload' | 'click' | 'fill' | 'isVisible';

function requirePageMethod(page: PageDriver, method: OptionalPageMethod, action: string): void {
  if (typeof page[method] === 'function') return;
  throw new MetaGraphError({ category: 'validation', message: `PageDriver.${method} is required for ${action}` });
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new MetaGraphError({ category: 'aborted', message: 'Login flow aborted' });
}

async function findVisibleSelector(page: PageDriver, selectors: readonly string[], timeoutMs?: number): Promise<string | undefined> {
  if (typeof page.isVisible !== 'function') return undefined;
  const opts = timeoutMs !== undefined ? { timeoutMs } : undefined;
  for (const selector of selectors) if (await page.isVisible(selector, opts)) return selector;
  return undefined;
}

async function submitCurrentForm(page: PageDriver, selectors: LoginSelectors, inputSelector: string): Promise<void> {
  const submitSelector = await findVisibleSelector(page, selectors.submitButtons);
  if (submitSelector !== undefined && typeof page.click === 'function') {
    await page.click(submitSelector);
    return;
  }
  if (typeof page.press === 'function') await page.press(inputSelector, 'Enter');
}

async function buildAuthenticatedResult(ctx: DomainContext, page: PageDriver, profile: WireProfile, stepsExecuted: number): Promise<LoginResult> {
  const cookies = await page.cookies();
  ctx.session?.updateCookies(cookies);
  const userCookie = cookies.find((c) => c.name === profile.cookies.userId && c.value.trim().length > 0);
  return {
    status: 'authenticated', authenticated: true, checkpoint: 'none',
    ...(userCookie !== undefined ? { userId: userCookie.value.trim() } : {}),
    cookies, stepsExecuted,
  };
}

function buildCheckpointResult(checkpoint: CheckpointCategory, stepsExecuted: number, reason?: string, cookies?: readonly PageCookie[]): LoginResult {
  const status = checkpoint === 'invalid_credentials' ? 'invalid_credentials' : 'checkpoint';
  return { status, authenticated: false, checkpoint, ...(cookies !== undefined ? { cookies } : {}), stepsExecuted, ...(reason !== undefined ? { reason } : {}) };
}

type StepOutcome = { readonly handled: boolean; readonly terminal?: LoginResult };

async function handleTwoFactorStep(page: PageDriver, selectors: LoginSelectors, options: LoginFlowOptions, steps: number): Promise<StepOutcome> {
  const input = await findVisibleSelector(page, selectors.twoFactorInputs);
  if (input === undefined || typeof page.fill !== 'function') return { handled: false };
  const secret = options.credentials?.twoFactorSecret;
  if (!secret || secret.trim().length === 0) return { handled: true, terminal: buildCheckpointResult('two_factor', steps, 'Missing 2FA secret') };
  await page.fill(input, generateTwoFactorCode(secret).code);
  await submitCurrentForm(page, selectors, input);
  return { handled: true };
}

async function handleEmailCodeStep(ctx: DomainContext, page: PageDriver, selectors: LoginSelectors, options: LoginFlowOptions, steps: number): Promise<StepOutcome> {
  const input = await findVisibleSelector(page, selectors.emailCodeInputs);
  if (input === undefined || typeof page.fill !== 'function') return { handled: false };
  if (ctx.mailInbox === undefined) return { handled: true, terminal: buildCheckpointResult('verification_code', steps, 'Missing MailInbox driver') };
  const msg = await ctx.mailInbox.waitForMessage({ timeoutMs: options.codeTimeoutMs ?? DEFAULT_CODE_TIMEOUT_MS, ...(options.signal !== undefined ? { signal: options.signal } : {}) });
  const code = msg !== null ? CODE_PATTERN.exec(`${msg.subject} ${msg.body}`)?.[1] : undefined;
  if (code === undefined) return { handled: true, terminal: buildCheckpointResult('verification_code', steps, 'Verification email code not received') };
  await page.fill(input, code);
  await submitCurrentForm(page, selectors, input);
  return { handled: true };
}

async function handleCaptchaStep(ctx: DomainContext, page: PageDriver, selectors: LoginSelectors, options: LoginFlowOptions, steps: number): Promise<StepOutcome> {
  const imgSelector = await findVisibleSelector(page, selectors.captchaImages);
  if (imgSelector === undefined) return { handled: false };
  if (ctx.captchaSolver === undefined) return { handled: true, terminal: buildCheckpointResult('captcha_challenge', steps, 'Missing CaptchaSolver driver') };
  const pageUrl = await resolvePageUrl(page);
  const answer = await ctx.captchaSolver.solve({ type: 'image', pageUrl }, { timeoutMs: options.codeTimeoutMs ?? DEFAULT_CODE_TIMEOUT_MS, ...(options.signal !== undefined ? { signal: options.signal } : {}) });
  if (answer === null || answer.trim().length === 0) return { handled: true, terminal: buildCheckpointResult('captcha_challenge', steps, 'Captcha solver returned empty answer') };
  if (typeof page.fill === 'function') await page.fill('input[name="captcha_response"]', answer);
  await submitCurrentForm(page, selectors, 'input[name="captcha_response"]');
  return { handled: true };
}

async function handleCredentialFillStep(page: PageDriver, selectors: LoginSelectors, options: LoginFlowOptions): Promise<boolean> {
  if (typeof page.fill !== 'function') return false;
  const userSel = await findVisibleSelector(page, selectors.usernameInputs);
  const passSel = await findVisibleSelector(page, selectors.passwordInputs);
  if (userSel === undefined && passSel === undefined) return false;
  if (userSel !== undefined && options.credentials?.username) await page.fill(userSel, options.credentials.username);
  if (passSel !== undefined && options.credentials?.password) await page.fill(passSel, options.credentials.password);
  await submitCurrentForm(page, selectors, passSel ?? userSel ?? selectors.submitButtons[0] ?? 'button[type="submit"]');
  return true;
}

async function handlePromptClearStep(page: PageDriver, selectors: LoginSelectors, checkpoint: CheckpointCategory): Promise<boolean> {
  if (typeof page.click !== 'function') return false;
  const candidates = checkpoint === 'consent_required' ? [...selectors.consentAcceptButtons, ...selectors.continueButtons] : selectors.continueButtons;
  const btn = await findVisibleSelector(page, candidates);
  if (btn === undefined) return false;
  await page.click(btn);
  return true;
}

async function executeCredentialTurn(
  ctx: DomainContext, page: PageDriver, selectors: LoginSelectors, options: LoginFlowOptions, checkpoint: CheckpointCategory, steps: number,
): Promise<LoginResult | undefined> {
  if (await findVisibleSelector(page, selectors.errorContainers)) return buildCheckpointResult('invalid_credentials', steps, 'Login error indicator visible');
  const twoFa = await handleTwoFactorStep(page, selectors, options, steps);
  if (twoFa.handled) return twoFa.terminal;
  const emailCode = await handleEmailCodeStep(ctx, page, selectors, options, steps);
  if (emailCode.handled) return emailCode.terminal;
  const captcha = await handleCaptchaStep(ctx, page, selectors, options, steps);
  if (captcha.handled) return captcha.terminal;
  if (await handleCredentialFillStep(page, selectors, options)) return undefined;
  if (options.autoClearPrompts !== false) await handlePromptClearStep(page, selectors, checkpoint);
  return undefined;
}

/** Authenticates a browser `PageDriver` session using supplied cookies and optional password prompt handling. */
export async function loginWithCookies(ctx: DomainContext, options: LoginFlowOptions = {}): Promise<LoginResult> {
  assertNotAborted(options.signal);
  const page = requirePage(ctx, 'loginWithCookies');
  requirePageMethod(page, 'setCookies', 'loginWithCookies');
  const rawCookies = options.credentials?.cookies;
  if (rawCookies === undefined || (typeof rawCookies === 'string' && rawCookies.trim().length === 0)) {
    throw new MetaGraphError({ category: 'validation', message: 'Cookies are required for loginWithCookies' });
  }
  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const canReload = typeof page.reload === 'function';
  if (!canReload && typeof page.goto !== 'function') {
    throw new MetaGraphError({ category: 'validation', message: 'PageDriver.reload or PageDriver.goto is required for loginWithCookies' });
  }
  await applyCookiesToPage(page, rawCookies, {
    profile, reload: canReload,
    ...(options.credentials?.username !== undefined ? { userId: options.credentials.username } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });
  if (!canReload && typeof page.goto === 'function') await page.goto(profile.origins.web);

  const selectors = mergeSelectors(options.selectors);
  if (options.credentials?.password && typeof page.fill === 'function') {
    const modalPass = await findVisibleSelector(page, ['[role="presentation"] input[name="pass"]']);
    if (modalPass !== undefined) {
      await page.fill(modalPass, options.credentials.password);
      await submitCurrentForm(page, selectors, modalPass);
    }
  }
  if (await isSessionAuthenticated(page, { profile, selectors: selectors.loggedIn, checkpointRules: options.checkpointRules ?? [] })) {
    return buildAuthenticatedResult(ctx, page, profile, 1);
  }
  const checkpoint = await inspectPageCheckpoint(page, options.checkpointRules);
  if (checkpoint.detected) return buildCheckpointResult(checkpoint.category, 1, 'Checkpoint encountered after cookie injection', await page.cookies());
  return { status: 'failed', authenticated: false, checkpoint: 'none', stepsExecuted: 1, reason: 'Cookie session is not authenticated' };
}

/** Authenticates a browser `PageDriver` session via credential state machine, local TOTP, email inbox, and captcha solver. */
export async function loginWithCredentials(ctx: DomainContext, options: LoginFlowOptions = {}): Promise<LoginResult> {
  assertNotAborted(options.signal);
  const page = requirePage(ctx, 'loginWithCredentials');
  for (const method of ['goto', 'fill', 'click', 'isVisible'] as const) requirePageMethod(page, method, 'loginWithCredentials');
  requireNonEmpty(options.credentials?.username ?? '', 'credentials.username');
  requireNonEmpty(options.credentials?.password ?? '', 'credentials.password');

  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const selectors = mergeSelectors(options.selectors);
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const stepDelayMs = options.stepDelayMs ?? 0;
  const startedAt = Date.now();
  if ((await resolvePageUrl(page)).length === 0 && typeof page.goto === 'function') await page.goto(profile.origins.web);

  for (let step = 1; step <= maxSteps; step += 1) {
    assertNotAborted(options.signal);
    if (Date.now() - startedAt > timeoutMs) return { status: 'failed', authenticated: false, checkpoint: 'none', stepsExecuted: step - 1, reason: 'Login timed out' };
    if (await isSessionAuthenticated(page, { profile, selectors: selectors.loggedIn, checkpointRules: options.checkpointRules ?? [] })) {
      return buildAuthenticatedResult(ctx, page, profile, step - 1);
    }
    const checkpoint = await inspectPageCheckpoint(page, options.checkpointRules);
    if (TERMINAL_CHECKPOINTS.has(checkpoint.category)) return buildCheckpointResult(checkpoint.category, step - 1, `Terminal checkpoint: ${checkpoint.category}`, await page.cookies());
    const terminal = await executeCredentialTurn(ctx, page, selectors, options, checkpoint.category, step);
    if (terminal !== undefined) return terminal;
    if (stepDelayMs > 0) await sleepAbortable(stepDelayMs, options.signal);
  }

  if (await isSessionAuthenticated(page, { profile, selectors: selectors.loggedIn, checkpointRules: options.checkpointRules ?? [] })) {
    return buildAuthenticatedResult(ctx, page, profile, maxSteps);
  }
  return { status: 'failed', authenticated: false, checkpoint: 'none', stepsExecuted: maxSteps, reason: 'Exceeded max login steps' };
}

/** High-level login orchestrator supporting cookie, credential, and cookie-then-credential fallback modes. */
export async function startLogin(ctx: DomainContext, options: LoginFlowOptions = {}): Promise<LoginResult> {
  assertNotAborted(options.signal);
  const page = requirePage(ctx, 'startLogin');
  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const selectors = mergeSelectors(options.selectors);
  const mode = options.mode ?? 'cookies_then_credentials';

  if (await isSessionAuthenticated(page, { profile, selectors: selectors.loggedIn, checkpointRules: options.checkpointRules ?? [] })) {
    return buildAuthenticatedResult(ctx, page, profile, 0);
  }
  if (mode === 'cookies') return loginWithCookies(ctx, options);
  if (mode === 'credentials') return loginWithCredentials(ctx, options);

  const hasCookies = options.credentials?.cookies !== undefined && (typeof options.credentials.cookies !== 'string' || options.credentials.cookies.trim().length > 0);
  const hasCreds = Boolean(options.credentials?.username?.trim() && options.credentials?.password?.trim());
  if (!hasCookies && !hasCreds) throw new MetaGraphError({ category: 'validation', message: 'Either cookies or username/password credentials must be provided' });
  if (hasCookies) {
    const cookieResult = await loginWithCookies(ctx, options);
    if (cookieResult.authenticated || cookieResult.status === 'checkpoint' || !hasCreds) return cookieResult;
  }
  return loginWithCredentials(ctx, options);
}
