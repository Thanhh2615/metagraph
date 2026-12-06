import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../protocol/wire-profile.js';

const DEFAULT_REV = '1000000000';
const DEFAULT_SPIN_BRANCH = 'trunk';
const DEFAULT_HASTE_SESSION = '0';
const DEFAULT_HSI = '0';

/** Extracted or synthesized session token bundle attached to outgoing protocol requests. */
export interface TokenBundle {
  readonly csrfToken: string;
  readonly csrfTokenAlt?: string;
  readonly lsdToken: string;
  readonly jazoest: string;
  readonly rev: string;
  readonly spinR: string;
  readonly spinB: string;
  readonly spinT: string;
  readonly hasteSession: string;
  readonly hsi: string;
  readonly dyn: string;
  readonly csr: string;
  readonly reqSeq: number;
  readonly fetchedAt: number;
}

interface MutableExtractedTokens {
  csrfToken?: string;
  csrfTokenAlt?: string;
  lsdToken?: string;
  rev?: string;
  spinR?: string;
  spinB?: string;
  spinT?: string;
  hasteSession?: string;
  hsi?: string;
}

const PATTERN_FIELD_MAP: ReadonlyArray<
  readonly [keyof WireProfile['htmlTokenPatterns'], keyof MutableExtractedTokens]
> = [
  ['csrf', 'csrfToken'],
  ['csrfAlt', 'csrfTokenAlt'],
  ['lsd', 'lsdToken'],
  ['rev', 'rev'],
  ['spinR', 'spinR'],
  ['spinB', 'spinB'],
  ['spinT', 'spinT'],
  ['hasteSession', 'hasteSession'],
  ['hsi', 'hsi'],
];

/** Computes the request integrity checksum `'2' + sum(UTF-16 char codes)` for a non-empty token. */
export function computeJazoest(token: string): string {
  if (token.length === 0) return '';
  let sum = 0;
  for (let i = 0; i < token.length; i += 1) {
    sum += token.charCodeAt(i);
  }
  return `2${sum}`;
}

function matchFirstPattern(html: string, patterns: readonly RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const safePattern = pattern.global
      ? new RegExp(pattern.source, pattern.flags.replace(/g/g, ''))
      : pattern;
    const match = safePattern.exec(html);
    const captured = match?.[1];
    if (captured !== undefined && captured.length > 0) {
      return captured.replace(/\\\//g, '/');
    }
  }
  return undefined;
}

/** Extracts protocol tokens from bootstrap HTML using `profile.htmlTokenPatterns`. */
export function extractTokensFromHtml(
  html: string,
  profile: WireProfile = DEFAULT_WIRE_PROFILE,
): Partial<TokenBundle> {
  if (html.length === 0) return {};
  const extracted: MutableExtractedTokens = {};
  for (const [patternKey, field] of PATTERN_FIELD_MAP) {
    const value = matchFirstPattern(html, profile.htmlTokenPatterns[patternKey]);
    if (value !== undefined) {
      extracted[field] = value;
    }
  }
  return extracted;
}

function nonEmptyOr(value: string | undefined, fallback: string): string {
  return value !== undefined && value.length > 0 ? value : fallback;
}

/** Completes a partial token map with deterministic defaults for missing runtime metadata fields. */
export function buildSyntheticTokens(
  partial: Partial<TokenBundle>,
  nowMs: number = Date.now(),
): TokenBundle {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const csrfToken = partial.csrfToken ?? '';
  const lsdToken = partial.lsdToken ?? '';
  const jazoestSeed = csrfToken.length > 0 ? csrfToken : lsdToken;
  const rev = nonEmptyOr(partial.rev, DEFAULT_REV);
  const reqSeq =
    partial.reqSeq !== undefined && Number.isFinite(partial.reqSeq) && partial.reqSeq >= 1
      ? Math.floor(partial.reqSeq)
      : 1;
  const fetchedAt =
    partial.fetchedAt !== undefined && Number.isFinite(partial.fetchedAt)
      ? partial.fetchedAt
      : safeNowMs;

  return {
    csrfToken,
    ...(partial.csrfTokenAlt !== undefined && partial.csrfTokenAlt.length > 0
      ? { csrfTokenAlt: partial.csrfTokenAlt }
      : {}),
    lsdToken,
    jazoest: nonEmptyOr(partial.jazoest, computeJazoest(jazoestSeed)),
    rev,
    spinR: nonEmptyOr(partial.spinR, rev),
    spinB: nonEmptyOr(partial.spinB, DEFAULT_SPIN_BRANCH),
    spinT: nonEmptyOr(partial.spinT, String(Math.floor(safeNowMs / 1000))),
    hasteSession: nonEmptyOr(partial.hasteSession, DEFAULT_HASTE_SESSION),
    hsi: nonEmptyOr(partial.hsi, DEFAULT_HSI),
    dyn: partial.dyn ?? '',
    csr: partial.csr ?? '',
    reqSeq,
    fetchedAt,
  };
}

/** Formats a positive request sequence number into a base-36 protocol counter string. */
export function formatRequestCounter(seq: number): string {
  const normalized = Number.isFinite(seq) && seq >= 1 ? Math.floor(seq) : 1;
  return normalized.toString(36);
}

/** Merges `override` token fields onto `base`, ignoring explicitly `undefined` override properties. */
export function mergeTokenPartials(
  base: Partial<TokenBundle>,
  override?: Partial<TokenBundle>,
): Partial<TokenBundle> {
  if (override === undefined) return base;
  return {
    ...base,
    ...(override.csrfToken !== undefined ? { csrfToken: override.csrfToken } : {}),
    ...(override.csrfTokenAlt !== undefined ? { csrfTokenAlt: override.csrfTokenAlt } : {}),
    ...(override.lsdToken !== undefined ? { lsdToken: override.lsdToken } : {}),
    ...(override.jazoest !== undefined ? { jazoest: override.jazoest } : {}),
    ...(override.rev !== undefined ? { rev: override.rev } : {}),
    ...(override.spinR !== undefined ? { spinR: override.spinR } : {}),
    ...(override.spinB !== undefined ? { spinB: override.spinB } : {}),
    ...(override.spinT !== undefined ? { spinT: override.spinT } : {}),
    ...(override.hasteSession !== undefined ? { hasteSession: override.hasteSession } : {}),
    ...(override.hsi !== undefined ? { hsi: override.hsi } : {}),
    ...(override.dyn !== undefined ? { dyn: override.dyn } : {}),
    ...(override.csr !== undefined ? { csr: override.csr } : {}),
    ...(override.reqSeq !== undefined ? { reqSeq: override.reqSeq } : {}),
    ...(override.fetchedAt !== undefined ? { fetchedAt: override.fetchedAt } : {}),
  };
}
