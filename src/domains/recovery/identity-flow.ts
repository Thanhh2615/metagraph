import { randomUUID } from 'node:crypto';
import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../../core/protocol/wire-profile.js';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import {
  type DomainCallOptions,
  type DomainContext,
  requireNonEmpty,
  toExecuteOptions,
} from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { extractBoundedJsonField, extractStepToken } from './detector.js';
import type {
  IdentityFlowResult,
  IdentityFlowStatus,
  IdentityStepName,
  RunIdentityFlowInput,
} from './types.js';

const OTP_CODE_PATTERN = /\b(\d{6})\b/;

interface StepEnvelope {
  readonly serialized: string;
  readonly token: string | undefined;
}

type ChallengeOutcome =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly status: IdentityFlowStatus; readonly reason: string; readonly token?: string };

function resolveActorId(ctx: DomainContext, options?: DomainCallOptions): string | undefined {
  const candidate = options?.actorId ?? options?.expectedActorId ?? ctx.session?.getActiveActorId();
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
}

function toEnvelope(res: ExecutionResult<unknown>): StepEnvelope {
  const payload = res.data !== undefined ? res.data : res.raw.mergedData;
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload ?? {});
  return { serialized, token: extractStepToken(serialized) };
}

function validateRecoveryUrl(rawUrl: string, profile: WireProfile): string {
  const trimmed = requireNonEmpty(rawUrl, 'recoveryUrl');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (cause) {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid recoveryUrl', retryable: false, cause });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MetaGraphError({ category: 'validation', message: 'recoveryUrl must use http:// or https://', retryable: false });
  }
  const allowedOrigins = new Set([new URL(profile.origins.web).origin, new URL(profile.origins.mobileWeb).origin]);
  if (!allowedOrigins.has(parsed.origin)) {
    throw new MetaGraphError({ category: 'validation', message: `Untrusted recoveryUrl origin '${parsed.origin}'`, retryable: false });
  }
  return trimmed;
}

async function resolveInitialToken(
  ctx: DomainContext,
  input: RunIdentityFlowInput,
  options?: DomainCallOptions,
): Promise<string | undefined> {
  if (input.initialToken !== undefined && input.initialToken.trim().length > 0) return input.initialToken.trim();
  if (input.html !== undefined) return extractStepToken(input.html);
  if (input.recoveryUrl === undefined) return undefined;
  const trustedUrl = validateRecoveryUrl(input.recoveryUrl, ctx.profile ?? DEFAULT_WIRE_PROFILE);
  if (ctx.page !== undefined) {
    if (typeof ctx.page.goto === 'function') await ctx.page.goto(trustedUrl);
    const html = await ctx.page.evaluate<unknown>('(function () { return document.documentElement ? document.documentElement.outerHTML : ""; })');
    return typeof html === 'string' ? extractStepToken(html) : undefined;
  }
  if (ctx.http === undefined) return undefined;
  const cookieHeader = ctx.session?.getCookieHeader() ?? '';
  const fetched = await ctx.http.fetchPage(trustedUrl, cookieHeader, options?.signal);
  return extractStepToken(fetched.html);
}

async function dispatchNavigate(
  ctx: DomainContext,
  step: IdentityStepName,
  token: string,
  steps: string[],
  options?: DomainCallOptions,
): Promise<StepEnvelope> {
  const actorId = resolveActorId(ctx, options);
  const res = await ctx.executor.execute(
    'recovery.navigateStep',
    {
      scale: 1,
      input: {
        client_mutation_id: createClientMutationId(),
        ...(actorId !== undefined ? { actor_id: actorId } : {}),
        step,
        token: { sensitive_string_value: token },
      },
    },
    toExecuteOptions(options),
  );
  steps.push(step);
  return toEnvelope(res);
}

async function handleEmailChallenge(
  ctx: DomainContext,
  token: string,
  input: RunIdentityFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<ChallengeOutcome> {
  const emailEnv = await dispatchNavigate(ctx, 'EMAIL_CAPTCHA', token, steps, options);
  const contactPoint = extractBoundedJsonField(emailEnv.serialized, 'contact_point');
  if (emailEnv.token === undefined || contactPoint === undefined) {
    return { ok: false, status: 'failed', reason: 'missing_email_contact_point' };
  }
  const execOpts = toExecuteOptions(options);
  const actorId = resolveActorId(ctx, options);
  const triggerRes = await ctx.executor.execute('recovery.triggerIdentityChallenge', {
    scale: 1,
    input: {
      client_token: emailEnv.token,
      trigger_event_type: 'XFAC_UNIVERSAL_ENTRY',
      xfac_appeal_type: 'CHECKPOINT_EPSILON',
      xfac_config: 'XFAC_EPSILON_EMAIL_OTP',
      nt_context: null,
      trigger_session_id: randomUUID(),
    },
  }, execOpts);
  const triggerToken = toEnvelope(triggerRes).token;
  if (triggerToken === undefined) return { ok: false, status: 'failed', reason: 'trigger_identity_failed' };
  const sendRes = await ctx.executor.execute('recovery.selectContactPoint', {
    scale: 1,
    input: {
      authenticity_wizard_contact_point_selection: { contact_point: contactPoint, contact_point_type: 'EMAIL', serialized_state: triggerToken },
      ...(actorId !== undefined ? { actor_id: actorId } : {}),
      client_mutation_id: createClientMutationId(),
    },
  }, execOpts);
  const sendToken = toEnvelope(sendRes).token;
  if (sendToken === undefined) return { ok: false, status: 'failed', reason: 'send_email_code_failed' };
  if (ctx.mailInbox === undefined) return { ok: false, status: 'awaiting_email_code', reason: 'mail_inbox_required', token: sendToken };
  const mail = await ctx.mailInbox.waitForMessage({
    ...(input.emailSenderPattern !== undefined ? { senderPattern: input.emailSenderPattern } : {}),
    ...(input.codeTimeoutMs !== undefined ? { timeoutMs: input.codeTimeoutMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const code = mail !== null ? OTP_CODE_PATTERN.exec(`${mail.subject} ${mail.body}`)?.[1] : undefined;
  if (code === undefined) return { ok: false, status: 'awaiting_email_code', reason: 'email_code_not_received', token: sendToken };
  const submitRes = await ctx.executor.execute('recovery.submitContactCode', {
    scale: 1,
    input: {
      authenticity_wizard_contact_point_confirmation: { confirmation_code: code, serialized_state: sendToken },
      ...(actorId !== undefined ? { actor_id: actorId } : {}),
      client_mutation_id: createClientMutationId(),
    },
  }, execOpts);
  const submitToken = toEnvelope(submitRes).token;
  if (submitToken === undefined) return { ok: false, status: 'failed', reason: 'submit_email_code_failed' };
  const authRes = await ctx.executor.execute('recovery.submitAuthenticityStep', {
    scale: 1,
    input: {
      client_mutation_id: createClientMutationId(),
      ...(actorId !== undefined ? { actor_id: actorId } : {}),
      is_karma_limit_reached: false,
      token: { sensitive_string_value: submitToken },
    },
  }, execOpts);
  const authToken = toEnvelope(authRes).token;
  return authToken !== undefined
    ? { ok: true, token: authToken }
    : { ok: false, status: 'failed', reason: 'authenticity_submit_failed' };
}

async function handleCaptchaChallenge(
  ctx: DomainContext,
  env: StepEnvelope,
  input: RunIdentityFlowInput,
  options?: DomainCallOptions,
): Promise<ChallengeOutcome> {
  const currentToken = env.token ?? '';
  const persisted = extractBoundedJsonField(env.serialized, 'captcha_persisted_data');
  if (ctx.captchaSolver === undefined || persisted === undefined) {
    return { ok: false, status: 'awaiting_captcha', reason: 'captcha_solver_required', token: currentToken };
  }
  const solution = await ctx.captchaSolver.solve(
    { type: input.captchaType ?? 'image', ...(input.captchaPageUrl !== undefined ? { pageUrl: input.captchaPageUrl } : {}), prompt: persisted },
    { ...(input.codeTimeoutMs !== undefined ? { timeoutMs: input.codeTimeoutMs } : {}), ...(options?.signal !== undefined ? { signal: options.signal } : {}) },
  );
  if (solution === null || solution.trim().length === 0) {
    return { ok: false, status: 'awaiting_captcha', reason: 'captcha_solution_missing', token: currentToken };
  }
  const actorId = resolveActorId(ctx, options);
  const res = await ctx.executor.execute(
    'recovery.submitCaptchaChallenge',
    { scale: 1, input: { client_mutation_id: createClientMutationId(), ...(actorId !== undefined ? { actor_id: actorId } : {}), captcha_persisted_data: persisted, code: solution.trim(), token: { sensitive_string_value: currentToken } } },
    toExecuteOptions(options),
  );
  const nextToken = toEnvelope(res).token;
  return nextToken !== undefined ? { ok: true, token: nextToken } : { ok: false, status: 'failed', reason: 'captcha_submit_failed' };
}

function parseBirthdayComponent(raw: number | string, label: string, min: number, max: number, exactDigits?: number): string {
  const str = String(raw).trim();
  if (!/^\d+$/.test(str) || (exactDigits !== undefined && str.length !== exactDigits)) {
    throw new MetaGraphError({ category: 'validation', message: `Invalid birthday ${label}`, retryable: false });
  }
  const value = Number(str);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new MetaGraphError({ category: 'validation', message: `Birthday ${label} must be between ${min} and ${max}`, retryable: false });
  }
  return String(value);
}

async function handleBirthdayChallenge(
  ctx: DomainContext,
  token: string,
  input: RunIdentityFlowInput,
  options?: DomainCallOptions,
): Promise<ChallengeOutcome> {
  if (input.birthday === undefined) return { ok: false, status: 'awaiting_birthday', reason: 'birthday_input_required', token };
  const day = parseBirthdayComponent(input.birthday.day, 'day', 1, 31);
  const month = parseBirthdayComponent(input.birthday.month, 'month', 1, 12);
  const year = parseBirthdayComponent(input.birthday.year, 'year', 1900, 2100, 4);
  const actorId = resolveActorId(ctx, options);
  const res = await ctx.executor.execute(
    'recovery.submitBirthdayChallenge',
    { scale: 1, input: { client_mutation_id: createClientMutationId(), ...(actorId !== undefined ? { actor_id: actorId } : {}), day, month, year, token: { sensitive_string_value: token } } },
    toExecuteOptions(options),
  );
  const nextToken = toEnvelope(res).token;
  return nextToken !== undefined ? { ok: true, token: nextToken } : { ok: false, status: 'failed', reason: 'birthday_submit_failed' };
}

async function handleAntiScriptingChallenges(
  ctx: DomainContext,
  env: StepEnvelope,
  input: RunIdentityFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<ChallengeOutcome> {
  const token = env.token ?? '';
  if (env.serialized.includes('captcha_persisted_data')) return handleCaptchaChallenge(ctx, env, input, options);
  if (env.serialized.includes('BIRTHDAY_CAPTCHA')) return handleBirthdayChallenge(ctx, token, input, options);
  if (env.serialized.includes('EMAIL_CAPTCHA') || env.serialized.includes('"EMAIL"')) {
    return handleEmailChallenge(ctx, token, input, steps, options);
  }
  if (env.serialized.includes('TEXT_MESSAGE_CAPTCHA')) {
    return { ok: false, status: 'awaiting_sms', reason: 'sms_challenge_required', token };
  }
  return { ok: true, token };
}

async function handlePasswordAndOutro(
  ctx: DomainContext,
  token: string,
  input: RunIdentityFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<IdentityFlowResult> {
  const pwEnv = await dispatchNavigate(ctx, 'CHANGE_PASSWORD', token, steps, options);
  if (pwEnv.token === undefined) return { status: 'failed', stepsCompleted: steps, reason: 'change_password_step_failed' };
  let activeToken = pwEnv.token;
  let passwordChanged: string | undefined;
  if (pwEnv.serialized.includes('EpsilonChangePasswordScreen')) {
    if (input.newPassword === undefined || input.newPassword.trim().length === 0) {
      return { status: 'failed', stepsCompleted: steps, reason: 'new_password_required', lastToken: activeToken };
    }
    const cleanPassword = requireNonEmpty(input.newPassword, 'newPassword');
    const actorId = resolveActorId(ctx, options);
    const pwRes = await ctx.executor.execute(
      'recovery.changePassword',
      { scale: 1, input: { client_mutation_id: createClientMutationId(), ...(actorId !== undefined ? { actor_id: actorId } : {}), new_password: { sensitive_string_value: cleanPassword }, token: { sensitive_string_value: activeToken } } },
      toExecuteOptions(options),
    );
    const nextToken = toEnvelope(pwRes).token;
    if (nextToken === undefined) return { status: 'failed', stepsCompleted: steps, reason: 'password_change_failed' };
    activeToken = nextToken;
    passwordChanged = cleanPassword;
  }
  const outroEnv = await dispatchNavigate(ctx, 'OUTRO', activeToken, steps, options);
  const title = extractBoundedJsonField(outroEnv.serialized, 'title');
  return {
    status: 'unlocked',
    stepsCompleted: steps,
    ...(passwordChanged !== undefined ? { passwordChanged } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(outroEnv.token !== undefined ? { lastToken: outroEnv.token } : {}),
  };
}

/** Runs the identity lock recovery finite state machine across stepper, challenge, password, and outro steps. */
export async function runIdentityRecoveryFlow(
  ctx: DomainContext,
  input: RunIdentityFlowInput,
  options?: DomainCallOptions,
): Promise<IdentityFlowResult> {
  const steps: string[] = [];
  const initialToken = await resolveInitialToken(ctx, input, options);
  if (initialToken === undefined) return { status: 'failed', stepsCompleted: steps, reason: 'missing_step_token' };
  const confirmEnv = await dispatchNavigate(ctx, 'STEPPER_CONFIRMATION', initialToken, steps, options);
  if (confirmEnv.token === undefined) return { status: 'failed', stepsCompleted: steps, reason: 'stepper_confirmation_failed' };
  let activeToken = confirmEnv.token;
  if (!confirmEnv.serialized.includes('CONTACT_POINT_REVIEW')) {
    const antiEnv = await dispatchNavigate(ctx, 'ANTI_SCRIPTING_STEP', activeToken, steps, options);
    if (antiEnv.token === undefined) return { status: 'failed', stepsCompleted: steps, reason: 'anti_scripting_step_failed' };
    const outcome = await handleAntiScriptingChallenges(ctx, antiEnv, input, steps, options);
    if (!outcome.ok) {
      return { status: outcome.status, stepsCompleted: steps, reason: outcome.reason, ...(outcome.token !== undefined ? { lastToken: outcome.token } : {}) };
    }
    activeToken = outcome.token;
  }
  const reviewEnv = await dispatchNavigate(ctx, 'CONTACT_POINT_REVIEW', activeToken, steps, options);
  if (reviewEnv.token === undefined) return { status: 'failed', stepsCompleted: steps, reason: 'contact_point_review_failed' };
  return handlePasswordAndOutro(ctx, reviewEnv.token, input, steps, options);
}
