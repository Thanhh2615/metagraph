import { MetaGraphError } from './errors.js';

interface ScannerState {
  readonly stack: Array<'{' | '['>;
  inString: boolean;
  escaped: boolean;
  startIndex: number;
}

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
    if (!inString && code === 0x22) {
      inString = true;
      continue;
    }
    if (!inString) continue;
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

function createParseError(message: string, operationKey?: string, cause?: unknown): MetaGraphError {
  return new MetaGraphError({
    category: 'parse',
    message,
    ...(operationKey !== undefined ? { operationKey } : {}),
    ...(cause !== undefined ? { cause } : {}),
  });
}

function isWhitespaceCode(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function parseJsonSlice(slice: string, operationKey?: string): unknown {
  try {
    return JSON.parse(slice);
  } catch (error: unknown) {
    throw createParseError('Malformed JSON payload segment', operationKey, error);
  }
}

function handleClosingDelimiter(
  ch: '}' | ']',
  index: number,
  source: string,
  state: ScannerState,
  results: unknown[],
  operationKey?: string,
): void {
  const expected = ch === '}' ? '{' : '[';
  if (state.stack.pop() !== expected) {
    throw createParseError(`Mismatched JSON delimiter '${ch}' at offset ${index}`, operationKey);
  }
  if (state.stack.length === 0) {
    results.push(parseJsonSlice(source.slice(state.startIndex, index + 1), operationKey));
    state.startIndex = -1;
  }
}

function stepInsideString(ch: string, state: ScannerState): void {
  if (state.escaped) {
    state.escaped = false;
    return;
  }
  if (ch === '\\') {
    state.escaped = true;
    return;
  }
  if (ch === '"') {
    state.inString = false;
  }
}

function stepInsideContainer(
  ch: string,
  index: number,
  source: string,
  state: ScannerState,
  results: unknown[],
  operationKey?: string,
): void {
  if (state.inString) {
    stepInsideString(ch, state);
    return;
  }
  if (ch === '"') {
    state.inString = true;
    return;
  }
  if (ch === '{' || ch === '[') {
    state.stack.push(ch);
    return;
  }
  if (ch === '}' || ch === ']') {
    handleClosingDelimiter(ch, index, source, state, results, operationKey);
  }
}

/** Scans one or more top-level JSON objects/arrays separated by whitespace or concatenated directly. */
export function scanConcatenatedJson(text: string, operationKey?: string): unknown[] {
  const normalized = escapeRawJsonStringControls(text);
  const results: unknown[] = [];
  const state: ScannerState = { stack: [], inString: false, escaped: false, startIndex: -1 };

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charAt(i);
    if (state.stack.length > 0) {
      stepInsideContainer(ch, i, normalized, state, results, operationKey);
      continue;
    }
    if (isWhitespaceCode(normalized.charCodeAt(i))) continue;
    if (ch !== '{' && ch !== '[') {
      throw createParseError(`Unexpected token outside JSON container at offset ${i}`, operationKey);
    }
    state.startIndex = i;
    state.stack.push(ch);
  }

  if (state.inString || state.stack.length > 0) {
    throw createParseError('Unexpected end of JSON input', operationKey);
  }
  if (results.length === 0) {
    throw createParseError('Empty JSON payload', operationKey);
  }
  return results;
}
