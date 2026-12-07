import type { RecoveryDetectionResult, RecoveryFlowKind, RecoveryRule } from './types.js';

const MAX_SCAN_CHARS = 512_000;
const BUTTON_TOKEN_PATTERN = /"button_text"\s*:\s*"[^"\\]{0,256}"[^{}]{0,512}"token"\s*:\s*"([^"\\]{1,2048})"/;
const TOKEN_FIELD_PATTERN = /"token"\s*:\s*"([^"\\]{1,2048})"/;
const SERIALIZED_STATE_PATTERN = /"serialized_state"\s*:\s*"([^"\\]{1,2048})"/;
const UPDATED_TOKEN_PATTERN = /"updated_token"\s*:\s*"([^"\\]{1,2048})"/;

/** Default neutral URL and markup rules classifying account recovery flows. */
export const DEFAULT_RECOVERY_RULES: readonly RecoveryRule[] = [
  {
    flow: 'scraping_warning',
    urlPatterns: ['/scraping_warning'],
    htmlPatterns: ['scraping_warning', 'ScrapingWarning'],
  },
  {
    flow: 'account_lock',
    urlPatterns: ['/checkpoint/identity', '/checkpoint/locked', 'checkpoint_epsilon'],
    htmlPatterns: ['STEPPER_CONFIRMATION', 'ANTI_SCRIPTING_STEP', 'EpsilonChangePasswordScreen', 'CHECKPOINT_EPSILON'],
  },
  {
    flow: 'identity_verification',
    urlPatterns: ['/checkpoint/appeal', '/checkpoint/verification', '/checkpoint/ufac'],
    htmlPatterns: ['UFACBotCaptchaState', 'UFACContactPointChallenge', 'UFACImageUploadChallengeState', 'UFACAwaitingReviewState', 'useUFACSubmitActionMutation'],
  },
];

function matchesAnyPattern(haystack: string, patterns: readonly string[] | undefined): boolean {
  if (patterns === undefined || patterns.length === 0 || haystack.length === 0) return false;
  const lower = haystack.toLowerCase();
  return patterns.some((pattern) => lower.includes(pattern.toLowerCase()));
}

function findMatchingFlow(url: string, html: string, rules: readonly RecoveryRule[]): RecoveryFlowKind | undefined {
  for (const rule of rules) {
    if (matchesAnyPattern(url, rule.urlPatterns) || matchesAnyPattern(html, rule.htmlPatterns)) {
      return rule.flow;
    }
  }
  return undefined;
}

/** Extracts a bounded string field from serialized GraphQL/HTML text without catastrophic backtracking. */
export function extractBoundedJsonField(rawText: string, fieldName: string): string | undefined {
  if (typeof rawText !== 'string' || rawText.length === 0) return undefined;
  const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`"${escaped}"\\s*:\\s*"([^"\\\\]{1,2048})"`);
  const match = pattern.exec(rawText.slice(0, MAX_SCAN_CHARS));
  const value = match?.[1]?.trim();
  return value !== undefined && value.length > 0 ? value : undefined;
}

/** Extracts an initial or continuation step token from checkpoint HTML or serialized response payloads. */
export function extractStepToken(htmlOrPayload: string): string | undefined {
  if (typeof htmlOrPayload !== 'string' || htmlOrPayload.length === 0) return undefined;
  const bounded = htmlOrPayload.slice(0, MAX_SCAN_CHARS);
  for (const pattern of [BUTTON_TOKEN_PATTERN, UPDATED_TOKEN_PATTERN, SERIALIZED_STATE_PATTERN, TOKEN_FIELD_PATTERN]) {
    const match = pattern.exec(bounded);
    const candidate = match?.[1]?.trim();
    if (candidate !== undefined && candidate.length > 0) return candidate;
  }
  return undefined;
}

/** Classifies a recovery/checkpoint URL and optional HTML snapshot into a neutral `RecoveryFlowKind`. */
export function detectRecoveryFlow(
  url: string,
  html?: string,
  customRules?: readonly RecoveryRule[],
): RecoveryDetectionResult {
  const normalizedUrl = typeof url === 'string' ? url.trim() : '';
  const boundedHtml = typeof html === 'string' ? html.slice(0, MAX_SCAN_CHARS) : '';
  const customMatch = customRules !== undefined ? findMatchingFlow(normalizedUrl, boundedHtml, customRules) : undefined;
  const flow = customMatch ?? findMatchingFlow(normalizedUrl, boundedHtml, DEFAULT_RECOVERY_RULES) ?? 'unknown';
  const stepToken = boundedHtml.length > 0 ? extractStepToken(boundedHtml) : undefined;
  return {
    flow,
    url: normalizedUrl,
    ...(stepToken !== undefined ? { stepToken } : {}),
  };
}
