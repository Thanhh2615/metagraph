import { readFileSync } from 'node:fs';
import { MetaGraphError } from '../core/protocol/errors.js';
import { isRecord } from '../core/utils/guard.js';
import type { ReverseTokenLookup, TokenDictionary } from './types.js';

/** Wire tag markers for the tokenized binary XML node protocol. */
export const BINARY_TAG = {
  LIST_EMPTY: 0,
  DICTIONARY_0: 236,
  DICTIONARY_1: 237,
  DICTIONARY_2: 238,
  DICTIONARY_3: 239,
  PEER_JID: 246,
  AD_JID: 247,
  LIST_8: 248,
  LIST_16: 249,
  JID_PAIR: 250,
  HEX_8: 251,
  BINARY_8: 252,
  BINARY_20: 253,
  BINARY_32: 254,
  NIBBLE_8: 255,
} as const;

const MAX_SINGLE_BYTE_TOKENS = 236;
const MAX_DOUBLE_BYTE_DICTS = 4;
const MAX_DOUBLE_BYTE_ENTRIES = 256;

/** Minimal neutral default token dictionary; supply production dictionaries via `loadTokenDictionary`. */
export const DEFAULT_TOKEN_DICTIONARY: TokenDictionary = {
  singleByte: [
    '',
    'xmlstreamstart',
    'xmlstreamend',
    'type',
    'id',
    'from',
    'to',
    'xmlns',
    'iq',
    'message',
    'receipt',
    'ack',
    'presence',
    'notification',
    'chatstate',
    'composing',
    'paused',
    'get',
    'set',
    'result',
    'error',
    'available',
    'passive',
    'active',
    'ib',
    'offline',
    'dirty',
    'unified_session',
    'account_sync',
    'success',
    'failure',
    'reason',
    'participants',
    'participant',
    'recipient',
    'target',
    'jid',
    'enc',
    'v',
    'msg',
    'pkmsg',
    'franking',
    'franking_tag',
    'trace',
    'request_id',
    'encrypt',
    'registration',
    'identity',
    'list',
    'key',
    'skey',
    'value',
    'signature',
    'count',
    'users',
    'user',
    'devices',
    'device',
    'media_conn',
    'host',
    'hostname',
    'auth',
    'ttl',
    'auth_ttl',
    'retry',
    'delivery',
    'read',
    'read-self',
    'text',
    'class',
    'phash',
    'w:p',
    'w:m',
    'urn:xmpp:ping',
  ],
  doubleByte: [[], [], [], []],
};

function isStringArray(value: unknown, maxLength: number): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maxLength &&
    value.every((entry) => typeof entry === 'string')
  );
}

/** Validates an untrusted object as a well-formed `TokenDictionary`. */
export function validateTokenDictionary(raw: unknown): TokenDictionary {
  if (!isRecord(raw)) {
    throw new MetaGraphError({
      category: 'validation',
      message: 'Invalid token dictionary: expected a JSON object',
    });
  }
  const singleByte = raw['singleByte'];
  const doubleByte = raw['doubleByte'];
  if (!isStringArray(singleByte, MAX_SINGLE_BYTE_TOKENS)) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Invalid token dictionary: singleByte must be a string[] of length <= ${MAX_SINGLE_BYTE_TOKENS}`,
    });
  }
  if (!Array.isArray(doubleByte) || doubleByte.length > MAX_DOUBLE_BYTE_DICTS) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Invalid token dictionary: doubleByte must contain at most ${MAX_DOUBLE_BYTE_DICTS} string arrays`,
    });
  }
  const validatedDouble: string[][] = [];
  for (const bucket of doubleByte) {
    if (!isStringArray(bucket, MAX_DOUBLE_BYTE_ENTRIES)) {
      throw new MetaGraphError({
        category: 'validation',
        message: `Invalid token dictionary: each doubleByte table must be a string[] of length <= ${MAX_DOUBLE_BYTE_ENTRIES}`,
      });
    }
    validatedDouble.push([...bucket]);
  }
  return { singleByte: [...singleByte], doubleByte: validatedDouble };
}

/** Reads and validates an external UTF-8 JSON token dictionary file from disk. */
export function loadTokenDictionary(filePath: string): TokenDictionary {
  let content: string;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch (error: unknown) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Failed to read token dictionary file: ${filePath}`,
      cause: error,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error: unknown) {
    throw new MetaGraphError({
      category: 'parse',
      message: `Failed to parse token dictionary JSON: ${filePath}`,
      cause: error,
    });
  }
  return validateTokenDictionary(parsed);
}

function indexDoubleTable(
  table: readonly string[],
  dictIndex: number,
  target: Map<string, { readonly dict: number; readonly index: number }>,
): void {
  for (let idx = 0; idx < table.length; idx += 1) {
    const token = table[idx];
    if (token !== undefined && token.length > 0 && !target.has(token)) {
      target.set(token, { dict: dictIndex, index: idx });
    }
  }
}

/** Builds Map-based reverse lookup tables for encoding single- and double-byte tokens safely. */
export function buildReverseTokenLookup(dict: TokenDictionary): ReverseTokenLookup {
  const single = new Map<string, number>();
  for (let idx = 1; idx < dict.singleByte.length; idx += 1) {
    const token = dict.singleByte[idx];
    if (token !== undefined && token.length > 0 && !single.has(token)) {
      single.set(token, idx);
    }
  }
  const double = new Map<string, { readonly dict: number; readonly index: number }>();
  for (let dictIdx = 0; dictIdx < dict.doubleByte.length; dictIdx += 1) {
    const table = dict.doubleByte[dictIdx];
    if (table !== undefined) {
      indexDoubleTable(table, dictIdx, double);
    }
  }
  return { single, double };
}
