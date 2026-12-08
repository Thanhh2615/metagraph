import { MetaGraphError } from './errors.js';

const JSON_TOKEN_OR_NUMBER_RE = /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
const LARGE_INT_RE = /^-?\d{16,}$/;

function formatControlEscape(code: number): string {
  if (code === 0x0a) return '\\n';
  if (code === 0x0d) return '\\r';
  if (code === 0x09) return '\\t';
  return `\\u00${code.toString(16).padStart(2, '0')}`;
}

/** Escapes unescaped ASCII control bytes (0x00-0x1F) inside JSON string literals. */
export function escapeRawJsonStringControls(value: string): string {
  let inString = false;
  let escaped = false;
  let lastFlush = 0;
  const chunks: string[] = [];

  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (!inString) {
      if (code === 0x22) inString = true;
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (code === 0x5c) {
      escaped = true;
      continue;
    }
    if (code === 0x22) {
      inString = false;
      continue;
    }
    if (code < 0x20) {
      chunks.push(value.slice(lastFlush, i), formatControlEscape(code));
      lastFlush = i + 1;
    }
  }

  if (chunks.length === 0) return value;
  chunks.push(value.slice(lastFlush));
  return chunks.join('');
}

/**
 * Parses JSON while quoting unquoted `>= 16`-digit integers outside string literals
 * so 64-bit entity IDs do not lose precision in IEEE-754 numbers.
 */
export function parseJsonSafeBigInt(input: string): unknown {
  const normalized = input.replace(JSON_TOKEN_OR_NUMBER_RE, (token) => {
    if (token.startsWith('"')) return token;
    return LARGE_INT_RE.test(token) ? `"${token}"` : token;
  });
  return JSON.parse(normalized);
}

function createParseError(message: string, operationKey?: string, cause?: unknown): MetaGraphError {
  return new MetaGraphError({
    category: 'parse',
    message,
    ...(operationKey !== undefined ? { operationKey } : {}),
    ...(cause !== undefined ? { cause } : {}),
  });
}

function parseJsonSlice(slice: string, operationKey?: string): unknown {
  try {
    return parseJsonSafeBigInt(slice);
  } catch (error: unknown) {
    throw createParseError('Malformed JSON payload segment', operationKey, error);
  }
}

/** Scans one or more top-level JSON objects/arrays separated by whitespace or concatenated directly. */
export function scanConcatenatedJson(text: string, operationKey?: string): unknown[] {
  const normalized = escapeRawJsonStringControls(text);
  const results: unknown[] = [];
  const stack: Array<'{' | '['> = [];
  let inString = false;
  let escaped = false;
  let startIndex = -1;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charAt(i);
    if (stack.length === 0) {
      const code = normalized.charCodeAt(i);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) continue;
      if (ch !== '{' && ch !== '[') {
        throw createParseError(`Unexpected token outside JSON container at offset ${i}`, operationKey);
      }
      startIndex = i;
      stack.push(ch);
      continue;
    }

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      stack.push(ch);
    } else if (ch === '}' || ch === ']') {
      const expected = ch === '}' ? '{' : '[';
      if (stack.pop() !== expected) {
        throw createParseError(`Mismatched JSON delimiter '${ch}' at offset ${i}`, operationKey);
      }
      if (stack.length === 0) {
        results.push(parseJsonSlice(normalized.slice(startIndex, i + 1), operationKey));
        startIndex = -1;
      }
    }
  }

  if (inString || stack.length > 0) {
    throw createParseError('Unexpected end of JSON input', operationKey);
  }
  if (results.length === 0) {
    throw createParseError('Empty JSON payload', operationKey);
  }
  return results;
}
