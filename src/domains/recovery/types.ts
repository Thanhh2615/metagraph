import type { CaptchaChallenge } from '../../core/transport/contracts.js';

/** Neutral recovery checkpoint classification categories. */
export type RecoveryFlowKind =
  | 'account_lock'
  | 'identity_verification'
  | 'scraping_warning'
  | 'unknown';

/** Custom pattern matching rule accepted by `detectRecoveryFlow`. */
export interface RecoveryRule {
  readonly flow: Exclude<RecoveryFlowKind, 'unknown'>;
  readonly urlPatterns?: readonly string[];
  readonly htmlPatterns?: readonly string[];
}

/** Classification result returned by `detectRecoveryFlow`. */
export interface RecoveryDetectionResult {
  readonly flow: RecoveryFlowKind;
  readonly url: string;
  readonly stepToken?: string;
}

/** Terminal outcome statuses emitted by the identity lock recovery FSM. */
export type IdentityFlowStatus =
  | 'unlocked'
  | 'awaiting_captcha'
  | 'awaiting_birthday'
  | 'awaiting_sms'
  | 'awaiting_email_code'
  | 'failed';

/** Ordered stepper phases used in the identity lock recovery flow. */
export type IdentityStepName =
  | 'STEPPER_CONFIRMATION'
  | 'ANTI_SCRIPTING_STEP'
  | 'EMAIL_CAPTCHA'
  | 'CONTACT_POINT_REVIEW'
  | 'CHANGE_PASSWORD'
  | 'OUTRO';

/** Birthday input fields used when resolving a birthday challenge. */
export interface BirthdayChallengeInput {
  readonly day: string | number;
  readonly month: string | number;
  readonly year: string | number;
}

/** Configuration for `runIdentityRecoveryFlow`. */
export interface RunIdentityFlowInput {
  readonly initialToken?: string;
  readonly html?: string;
  readonly recoveryUrl?: string;
  readonly birthday?: BirthdayChallengeInput;
  readonly newPassword?: string;
  readonly emailSenderPattern?: RegExp;
  readonly codeTimeoutMs?: number;
  readonly phoneCountryCode?: string;
  readonly captchaType?: CaptchaChallenge['type'];
  readonly captchaPageUrl?: string;
}

/** Result returned by `runIdentityRecoveryFlow`. */
export interface IdentityFlowResult {
  readonly status: IdentityFlowStatus;
  readonly stepsCompleted: readonly string[];
  readonly passwordChanged?: string;
  readonly title?: string;
  readonly reason?: string;
  readonly lastToken?: string;
}

/** Terminal outcome statuses emitted by the account verification FSM. */
export type VerificationFlowStatus =
  | 'awaiting_review'
  | 'requires_manual_selfie'
  | 'awaiting_captcha'
  | 'awaiting_phone'
  | 'awaiting_code'
  | 'awaiting_image'
  | 'failed';

/** Optional port uploading a checkpoint verification photo and returning its receipt handle. */
export type CheckpointPhotoUploader = (
  filePath: string,
  options?: { readonly signal?: AbortSignal },
) => Promise<string>;

/** Configuration for `runVerificationFlow`. */
export interface RunVerificationFlowInput {
  readonly enrollmentId?: string;
  readonly caller?: string;
  readonly countryCode?: string;
  readonly imagePath?: string;
  readonly imagePaths?: readonly string[];
  readonly uploadCheckpointPhoto?: CheckpointPhotoUploader;
  readonly captchaType?: CaptchaChallenge['type'];
  readonly captchaPageUrl?: string;
  readonly captchaSiteKey?: string;
  readonly maxCaptchaAttempts?: number;
  readonly maxSteps?: number;
  readonly codeTimeoutMs?: number;
}

/** Result returned by `runVerificationFlow`. */
export interface VerificationFlowResult {
  readonly status: VerificationFlowStatus;
  readonly stepsCompleted: readonly string[];
  readonly phoneNumber?: string;
  readonly uploadHandle?: string;
  readonly reason?: string;
  readonly lastPayload?: unknown;
}
