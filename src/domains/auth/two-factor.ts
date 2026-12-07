import { MetaGraphError } from '../../core/protocol/errors.js';
import { generateTotp, type TotpOptions } from '../../core/utils/totp.js';
import { requireNonEmpty } from '../_shared/context.js';
import type { TotpGenerationResult } from './types.js';

/** Normalizes a Base32 2FA secret by stripping whitespace and hyphens and rejecting empty values. */
export function normalizeTwoFactorSecret(secret: string): string {
  const cleaned = requireNonEmpty(secret, 'twoFactorSecret').replace(/[\s-]+/g, '').toUpperCase();
  if (cleaned.length === 0) {
    throw new MetaGraphError({ category: 'validation', message: 'twoFactorSecret must not be empty' });
  }
  return cleaned;
}

/** Generates a local RFC 6238 SHA-1 TOTP code and remaining period window without external network calls. */
export function generateTwoFactorCode(secret: string, options?: TotpOptions): TotpGenerationResult {
  const normalized = normalizeTwoFactorSecret(secret);
  const periodSeconds = options?.periodSeconds ?? 30;
  const digits = options?.digits ?? 6;
  const timestampMs = options?.timestampMs ?? Date.now();
  try {
    const code = generateTotp(normalized, { timestampMs, periodSeconds, digits });
    const elapsedInPeriod = Math.floor(timestampMs / 1000) % periodSeconds;
    const remainingSeconds = periodSeconds - elapsedInPeriod;
    return { code, periodSeconds, digits, remainingSeconds };
  } catch (error: unknown) {
    throw new MetaGraphError({
      category: 'validation',
      message: error instanceof Error ? error.message : 'Invalid TOTP configuration',
      cause: error,
    });
  }
}

/** Convenience wrapper returning only the generated local TOTP code string. */
export function getTwoFactorCode(secret: string, options?: TotpOptions): string {
  return generateTwoFactorCode(secret, options).code;
}
