import { randomUUID } from 'node:crypto';
import { isRecord } from '../../core/utils/guard.js';

const DEFAULT_SPIN_PATTERN = /\{([^{}]+)\}/g;
const MENTION_PATTERN = /@\[(\d+)\]/g;
const KEYCAP_PATTERN = /\[q(\d+)\]/g;
const STRIP_AT_URL_PATTERN = /@(?=https?:\/\/)/gi;
const ZERO_WIDTH_PATTERN = /\u200B|\u200C|\u200D|\u2060/g;
const ALPHANUMERIC_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const DEFAULT_SMILE_LIST = ['😊', '👍', '🎉', '✨', '🔥', '💯', '🙌', '👏'] as const;

/** Mention span metadata matching upstream GraphQL range inputs. */
export interface MentionRange {
  readonly entity: { readonly id: string };
  readonly offset: number;
  readonly length: number;
}

/** Formatted comment payload produced by `formatCommentMessage`. */
export interface FormattedCommentMessage {
  readonly text: string;
  readonly ranges: readonly MentionRange[];
  readonly hasUrl: boolean;
}

/** Optional deterministic controls for `spinText`. */
export interface SpinTextOptions {
  readonly index?: number;
  readonly random?: () => number;
  readonly now?: () => Date;
  readonly pattern?: RegExp;
}

/** Optional async or sync lookup resolving a numeric user/entity ID to its display name. */
export type MentionNameResolver = (id: string) => Promise<string | undefined> | string | undefined;

function randomAlphanumeric(length: number, random: () => number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) out += ALPHANUMERIC_CHARS[Math.floor(random() * ALPHANUMERIC_CHARS.length)] ?? 'A';
  return out;
}

function pickSpinChoice(choices: readonly string[], index: number | undefined, random: () => number): string {
  if (choices.length === 0) return '';
  if (index !== undefined) return choices[((index % choices.length) + choices.length) % choices.length]?.trim() ?? '';
  return choices[Math.floor(random() * choices.length)]?.trim() ?? '';
}

function expandSpecialTokens(text: string, random: () => number, now: () => Date): string {
  return text
    .replace(/\$text/g, () => randomAlphanumeric(6, random))
    .replace(/\$number/g, () => String(Math.floor(random() * 100)))
    .replace(/\$date/g, () => now().toLocaleDateString())
    .replace(/\$timespan/g, () => String(Math.floor(now().getTime() / 1000)))
    .replace(/\$time/g, () => now().toLocaleString())
    .replace(/\$smile/g, () => DEFAULT_SMILE_LIST[Math.floor(random() * DEFAULT_SMILE_LIST.length)] ?? '😊');
}

/** Resolves `{A|B}` spintax choices and expands `$text/$number/$date/$timespan/$time/$smile` tokens. */
export function spinText(template: string, options?: SpinTextOptions): string {
  if (typeof template !== 'string' || template.length === 0) return '';
  const random = options?.random ?? Math.random;
  const now = options?.now ?? (() => new Date());
  const pattern = options?.pattern ?? DEFAULT_SPIN_PATTERN;
  let current = template;
  for (let pass = 0; pass < (options?.pattern !== undefined ? 1 : 5); pass += 1) {
    let changed = false;
    current = current.replace(pattern, (_m, rawOptions: string) => {
      changed = true;
      return pickSpinChoice(rawOptions.split('|'), options?.index, random);
    });
    if (!changed) break;
  }
  return expandSpecialTokens(current, random, now);
}

/** Replaces `[q<digits>]` placeholders with Unicode keycap digit emoji sequences. */
export function convertDigitsToKeycaps(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return '';
  return text.replace(KEYCAP_PATTERN, (_m, digits: string) => digits.split('').map((d) => `${d}\uFE0F\u20E3`).join(''));
}

/** Extracts Unicode codepoint-aware `@[<id>]` mention offsets and lengths without replacing text. */
export function extractMentionIds(content: string): MentionRange[] {
  if (typeof content !== 'string' || content.length === 0) return [];
  const ranges: MentionRange[] = [];
  for (const match of content.matchAll(MENTION_PATTERN)) {
    const id = match[1];
    if (id !== undefined && match.index !== undefined) {
      ranges.push({ entity: { id }, offset: [...content.slice(0, match.index)].length, length: [...`@[${id}]`].length });
    }
  }
  return ranges;
}

async function resolveCachedName(id: string, cache: Map<string, string | undefined>, resolver?: MentionNameResolver): Promise<string | undefined> {
  if (resolver === undefined) return undefined;
  if (cache.has(id)) return cache.get(id);
  const resolved = (await resolver(id))?.trim();
  const value = resolved !== undefined && resolved.length > 0 ? resolved : undefined;
  cache.set(id, value);
  return value;
}

/** Resolves `@[<id>]` mentions via optional lookup and returns updated text with accurate codepoint offsets. */
export async function buildMentionMessage(content: string, resolveName?: MentionNameResolver): Promise<{ readonly text: string; readonly ranges: MentionRange[] }> {
  if (typeof content !== 'string' || content.length === 0) return { text: '', ranges: [] };
  const cache = new Map<string, string | undefined>();
  const ranges: MentionRange[] = [];
  let text = content;
  let shift = 0;
  for (const match of content.matchAll(MENTION_PATTERN)) {
    const id = match[1];
    if (id === undefined || match.index === undefined) continue;
    const placeholder = `@[${id}]`;
    const idx = match.index + shift;
    const displayName = await resolveCachedName(id, cache, resolveName);
    if (displayName !== undefined) {
      text = `${text.slice(0, idx)}${displayName}${text.slice(idx + placeholder.length)}`;
      shift += displayName.length - placeholder.length;
    }
    ranges.push({ entity: { id }, offset: [...text.slice(0, idx)].length, length: [...(displayName ?? placeholder)].length });
  }
  return { text, ranges };
}

/** Cleans `@https://...` and zero-width characters, resolves mentions, and flags embedded URLs. */
export async function formatCommentMessage(commentText: string, resolveName?: MentionNameResolver): Promise<FormattedCommentMessage> {
  const cleaned = (typeof commentText === 'string' ? commentText : '').replace(STRIP_AT_URL_PATTERN, '').replace(ZERO_WIDTH_PATTERN, '');
  const { text, ranges } = await buildMentionMessage(cleaned, resolveName);
  return { text, ranges, hasUrl: /https?:\/\//i.test(text) };
}

function isExistingRichTextPayload(source: string): boolean {
  if (!source.trimStart().startsWith('{')) return false;
  try {
    const parsed: unknown = JSON.parse(source);
    return isRecord(parsed) && Array.isArray(parsed['blocks']);
  } catch { return false; }
}

/** Converts plain multi-line text into Draft-style rich text JSON blocks idempotently. */
export function toRichTextBlocks(text: string): string {
  const source = typeof text === 'string' ? text : '';
  if (isExistingRichTextPayload(source)) return source;
  const blocks = source.length > 0 ? source.split(/\r?\n/) : [''];
  const count = blocks.length;
  return JSON.stringify({
    blocks, block_types: Array<number>(count).fill(0), block_depths: Array<number>(count).fill(0),
    block_data: Array<string>(count).fill('{}'), inline_styles: Array<string>(count).fill('[]'),
    entities: Array<string>(count).fill('[]'), entity_map: '{}',
  });
}

/** Generates a random RFC-4122 v4 client mutation identifier. */
export function createClientMutationId(): string {
  return randomUUID();
}
