import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import {
  DEFAULT_RECOVERY_RULES,
  detectRecoveryFlow,
  extractBoundedJsonField,
  extractStepToken,
} from './detector.js';
import { runIdentityRecoveryFlow } from './identity-flow.js';
import type {
  IdentityFlowResult,
  RecoveryDetectionResult,
  RecoveryRule,
  RunIdentityFlowInput,
  RunVerificationFlowInput,
  VerificationFlowResult,
} from './types.js';
import { runVerificationFlow } from './verification-flow.js';

export {
  DEFAULT_RECOVERY_RULES,
  detectRecoveryFlow,
  extractBoundedJsonField,
  extractStepToken,
};
export { runIdentityRecoveryFlow } from './identity-flow.js';
export { runVerificationFlow } from './verification-flow.js';
export type {
  BirthdayChallengeInput,
  CheckpointPhotoUploader,
  IdentityFlowResult,
  IdentityFlowStatus,
  IdentityStepName,
  RecoveryDetectionResult,
  RecoveryFlowKind,
  RecoveryRule,
  RunIdentityFlowInput,
  RunVerificationFlowInput,
  VerificationFlowResult,
  VerificationFlowStatus,
} from './types.js';

/** Bound recovery domain module interface exposed on `MetaGraphClient.domains.recovery`. */
export interface RecoveryDomain {
  detectFlow(url: string, html?: string, customRules?: readonly RecoveryRule[]): RecoveryDetectionResult;
  extractStepToken(htmlOrPayload: string): string | undefined;
  runIdentityFlow(input: RunIdentityFlowInput, options?: DomainCallOptions): Promise<IdentityFlowResult>;
  runVerificationFlow(input: RunVerificationFlowInput, options?: DomainCallOptions): Promise<VerificationFlowResult>;
}

/** Creates a bound `RecoveryDomain` backed by `ctx`. */
export function createRecoveryDomain(ctx: DomainContext): RecoveryDomain {
  return {
    detectFlow: (url, html, customRules) => detectRecoveryFlow(url, html, customRules),
    extractStepToken: (htmlOrPayload) => extractStepToken(htmlOrPayload),
    runIdentityFlow: (input, options) => runIdentityRecoveryFlow(ctx, input, options),
    runVerificationFlow: (input, options) => runVerificationFlow(ctx, input, options),
  };
}
