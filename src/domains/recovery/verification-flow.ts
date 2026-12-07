import type { CaptchaChallenge, PhoneNumberAllocation } from '../../core/transport/contracts.js';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import { type DomainCallOptions, type DomainContext, toExecuteOptions } from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { uploadCheckpointMedia } from '../media/photo-uploader.js';
import { extractBoundedJsonField } from './detector.js';
import type {
  RunVerificationFlowInput,
  VerificationFlowResult,
  VerificationFlowStatus,
} from './types.js';

const DEFAULT_MAX_STEPS = 15;
const DEFAULT_MAX_CAPTCHA_ATTEMPTS = 3;

interface FlowState {
  readonly serialized: string;
  readonly payload: unknown;
  captchaAttempts: number;
  allocation: PhoneNumberAllocation | undefined;
  uploadHandle: string | undefined;
  unsetTried: boolean;
}

type StepTransition =
  | { readonly done: true; readonly status: VerificationFlowStatus; readonly reason?: string }
  | { readonly done: false; readonly serialized: string; readonly payload: unknown };

function resolveActorId(ctx: DomainContext, options?: DomainCallOptions): string | undefined {
  const candidate = options?.actorId ?? options?.expectedActorId ?? ctx.session?.getActiveActorId();
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
}

function serializeResult(res: ExecutionResult<unknown>): { readonly serialized: string; readonly payload: unknown } {
  const payload = res.data !== undefined ? res.data : res.raw.mergedData;
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload ?? {});
  return { serialized, payload };
}

async function dispatchVerificationAction(
  ctx: DomainContext,
  action: string,
  extraInput: Readonly<Record<string, unknown>>,
  input: RunVerificationFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<{ readonly serialized: string; readonly payload: unknown }> {
  const actorId = resolveActorId(ctx, options);
  const opKey = action === 'UPLOAD_IMAGE' ? 'recovery.submitVerificationImage' : 'recovery.submitVerificationAction';
  const res = await ctx.executor.execute(
    opKey,
    {
      designSystem: 'FDS',
      scale: 1,
      input: {
        client_mutation_id: createClientMutationId(),
        ...(actorId !== undefined ? { actor_id: actorId } : {}),
        action,
        caller: input.caller ?? null,
        enrollment_id: input.enrollmentId ?? null,
        ...extraInput,
      },
    },
    toExecuteOptions(options),
  );
  steps.push(action);
  return serializeResult(res);
}

function inferCaptchaChallenge(serialized: string, input: RunVerificationFlowInput): CaptchaChallenge {
  const type: CaptchaChallenge['type'] = input.captchaType
    ?? (serialized.includes('RECAPTCHA') ? 'recaptcha' : 'unknown');
  const siteKey = input.captchaSiteKey ?? extractBoundedJsonField(serialized, 'site_key');
  const pageUrl = input.captchaPageUrl ?? extractBoundedJsonField(serialized, 'page_url');
  return {
    type,
    ...(siteKey !== undefined ? { siteKey } : {}),
    ...(pageUrl !== undefined ? { pageUrl } : {}),
  };
}

async function stepCaptcha(
  ctx: DomainContext,
  state: FlowState,
  input: RunVerificationFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<StepTransition> {
  const maxAttempts = input.maxCaptchaAttempts ?? DEFAULT_MAX_CAPTCHA_ATTEMPTS;
  if (ctx.captchaSolver === undefined || state.captchaAttempts >= maxAttempts) {
    return { done: true, status: 'awaiting_captcha', reason: state.captchaAttempts >= maxAttempts ? 'captcha_attempts_exhausted' : 'captcha_solver_required' };
  }
  state.captchaAttempts += 1;
  const solution = await ctx.captchaSolver.solve(inferCaptchaChallenge(state.serialized, input), {
    ...(input.codeTimeoutMs !== undefined ? { timeoutMs: input.codeTimeoutMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (solution === null || solution.trim().length === 0) {
    return { done: true, status: 'awaiting_captcha', reason: 'captcha_solution_missing' };
  }
  const persistData = extractBoundedJsonField(state.serialized, 'captcha_persist_data')
    ?? extractBoundedJsonField(state.serialized, 'bot_captcha_persist_data')
    ?? '';
  const next = await dispatchVerificationAction(
    ctx,
    'SUBMIT_BOT_CAPTCHA_RESPONSE',
    { bot_captcha_persist_data: persistData, bot_captcha_response: solution.trim() },
    input,
    steps,
    options,
  );
  return { done: false, ...next };
}

async function stepSetPhone(
  ctx: DomainContext,
  state: FlowState,
  input: RunVerificationFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<StepTransition> {
  if (state.serialized.includes('ADD_NEW_CORRESPONDENCE_EMAIL')) {
    return { done: true, status: 'failed', reason: 'correspondence_email_required' };
  }
  if (ctx.phoneVerifier === undefined) {
    return { done: true, status: 'awaiting_phone', reason: 'phone_verifier_required' };
  }
  if (state.allocation !== undefined) {
    if (typeof ctx.phoneVerifier.release === 'function') {
      await ctx.phoneVerifier.release(state.allocation.requestId).catch(() => undefined);
    }
    state.allocation = undefined;
  }
  const countryCode = input.countryCode ?? 'US';
  const allocation = await ctx.phoneVerifier.requestNumber({
    countryCode,
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  state.allocation = allocation;
  const next = await dispatchVerificationAction(
    ctx,
    'SET_CONTACT_POINT',
    { contactpoint: allocation.phoneNumber, country_code: allocation.countryCode ?? countryCode },
    input,
    steps,
    options,
  );
  return { done: false, ...next };
}

async function stepSubmitPhoneCode(
  ctx: DomainContext,
  state: FlowState,
  input: RunVerificationFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<StepTransition> {
  if (state.allocation === undefined) {
    if (!state.unsetTried) {
      state.unsetTried = true;
      const reset = await dispatchVerificationAction(ctx, 'UNSET_CONTACT_POINT', {}, input, steps, options);
      return { done: false, ...reset };
    }
    return { done: true, status: 'awaiting_code', reason: 'phone_allocation_missing' };
  }
  if (ctx.phoneVerifier === undefined) {
    return { done: true, status: 'awaiting_code', reason: 'phone_verifier_required' };
  }
  const code = await ctx.phoneVerifier.waitForCode({
    requestId: state.allocation.requestId,
    ...(input.codeTimeoutMs !== undefined ? { timeoutMs: input.codeTimeoutMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (code === null || code.trim().length === 0) {
    return { done: true, status: 'awaiting_code', reason: 'sms_code_not_received' };
  }
  const next = await dispatchVerificationAction(ctx, 'SUBMIT_CODE', { code: code.trim() }, input, steps, options);
  return { done: false, ...next };
}

async function stepUploadImage(
  ctx: DomainContext,
  state: FlowState,
  input: RunVerificationFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<StepTransition> {
  if (state.serialized.includes('ivs_selfie') && !state.serialized.includes('UFACFilePickerImageUpload')) {
    return { done: true, status: 'requires_manual_selfie', reason: 'selfie_capture_required' };
  }
  if (state.serialized.includes('UFACIVSImageUploadScreenState')) {
    return { done: true, status: 'requires_manual_selfie', reason: 'id_document_manual_upload_required' };
  }
  const imagePath = input.imagePath ?? input.imagePaths?.[0];
  if (imagePath === undefined || imagePath.trim().length === 0) {
    return { done: true, status: 'awaiting_image', reason: 'verification_image_path_required' };
  }
  const handle = input.uploadCheckpointPhoto !== undefined
    ? await input.uploadCheckpointPhoto(imagePath, options?.signal !== undefined ? { signal: options.signal } : undefined)
    : (await uploadCheckpointMedia(ctx, { filePath: imagePath, ...(options?.signal !== undefined ? { signal: options.signal } : {}) }, options)).handle;
  state.uploadHandle = handle;
  const next = await dispatchVerificationAction(ctx, 'UPLOAD_IMAGE', { image_upload_handle: handle }, input, steps, options);
  return { done: false, ...next };
}

async function advanceVerificationState(
  ctx: DomainContext,
  state: FlowState,
  input: RunVerificationFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<StepTransition> {
  const s = state.serialized;
  if (s.includes('UFACIVSSelfieVideoUploadScreenState')) return { done: true, status: 'requires_manual_selfie', reason: 'video_selfie_required' };
  if (s.includes('UFACIVSImageUploadScreenState')) return { done: true, status: 'requires_manual_selfie', reason: 'id_document_manual_upload_required' };
  if (s.includes('UFACAwaitingReviewState')) return { done: true, status: 'awaiting_review' };
  if (s.includes('UFACBotCaptchaState')) return stepCaptcha(ctx, state, input, steps, options);
  if (s.includes('UFACContactPointChallengeSetContactPointState')) return stepSetPhone(ctx, state, input, steps, options);
  if (s.includes('UFACContactPointChallengeSubmitCodeState')) return stepSubmitPhoneCode(ctx, state, input, steps, options);
  if (s.includes('UFACImageUploadChallengeState')) return stepUploadImage(ctx, state, input, steps, options);
  return { done: true, status: 'failed', reason: 'unrecognized_verification_state' };
}

function buildFinalResult(
  status: VerificationFlowStatus,
  stepsCompleted: readonly string[],
  state: FlowState,
  reason?: string,
): VerificationFlowResult {
  return {
    status,
    stepsCompleted,
    ...(state.allocation?.phoneNumber !== undefined ? { phoneNumber: state.allocation.phoneNumber } : {}),
    ...(state.uploadHandle !== undefined ? { uploadHandle: state.uploadHandle } : {}),
    ...(reason !== undefined ? { reason } : {}),
    lastPayload: state.payload,
  };
}

async function executeVerificationLoop(
  ctx: DomainContext,
  state: FlowState,
  maxSteps: number,
  input: RunVerificationFlowInput,
  steps: string[],
  options?: DomainCallOptions,
): Promise<VerificationFlowResult> {
  for (let stepIdx = 0; stepIdx < maxSteps; stepIdx += 1) {
    const transition = await advanceVerificationState(ctx, state, input, steps, options);
    if (transition.done) return buildFinalResult(transition.status, steps, state, transition.reason);
    Object.assign(state, { serialized: transition.serialized, payload: transition.payload });
  }
  return buildFinalResult('failed', steps, state, 'verification_max_steps_exceeded');
}

/** Runs the bounded account verification FSM across proceed, captcha, phone, and photo upload states. */
export async function runVerificationFlow(
  ctx: DomainContext,
  input: RunVerificationFlowInput,
  options?: DomainCallOptions,
): Promise<VerificationFlowResult> {
  const steps: string[] = [];
  const maxSteps = input.maxSteps ?? DEFAULT_MAX_STEPS;
  const initial = await dispatchVerificationAction(ctx, 'PROCEED', {}, input, steps, options);
  const state: FlowState = {
    serialized: initial.serialized,
    payload: initial.payload,
    captchaAttempts: 0,
    allocation: undefined,
    uploadHandle: undefined,
    unsetTried: false,
  };
  try {
    return await executeVerificationLoop(ctx, state, maxSteps, input, steps, options);
  } finally {
    if (state.allocation !== undefined && typeof ctx.phoneVerifier?.release === 'function') {
      await ctx.phoneVerifier.release(state.allocation.requestId).catch(() => undefined);
    }
  }
}
