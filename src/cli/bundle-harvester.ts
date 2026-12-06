import { readdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { DEFAULT_WIRE_PROFILE } from '../core/protocol/wire-profile.js';
import { isForbiddenKey } from '../core/utils/guard.js';
import type { OperationKind, OperationSpec, OverrideDocument } from '../registry/types.js';
import { mergeHarvestedSpecs, resolveHarvestOperationKey } from './har-harvester.js';

const PARAMS_START_RE = /(?:^|[^\w$])["']?params["']?\s*:\s*\{/g;
const ARG_DEFS_START_RE = /(?:^|[^\w$])["']?argumentDefinitions["']?\s*:\s*\[/g;
const PROP_ID_RE = /(?:^|[,{\s])["']?id["']?\s*:\s*["'](\d{1,32})["']/;
const PROP_NAME_RE = /(?:^|[,{\s])["']?name["']?\s*:\s*["']([A-Za-z0-9_$.]{1,200})["']/;
const PROP_KIND_RE = /(?:^|[,{\s])["']?operationKind["']?\s*:\s*["'](query|mutation)["']/;
const ARG_KIND_RE = /(?:^|[,{\s])["']?kind["']?\s*:\s*["']([A-Za-z0-9_]{1,64})["']/;
const JS_EXTENSIONS: ReadonlySet<string> = new Set(['.js', '.mjs', '.cjs']);
const MAX_PARAMS_SCAN = 4096;
const MAX_ARG_SCAN = 8192;
const MAX_CONTEXT_BACK = 32768;
const MAX_CONTEXT_FORWARD = 16384;

interface ScanQuoteState {
  quote: string;
  escaped: boolean;
}

interface ParamsBlock {
  readonly openBrace: number;
  readonly closeBrace: number;
  readonly body: string;
}

function stepQuoteState(ch: string, state: ScanQuoteState): boolean {
  if (state.quote.length === 0) {
    if (ch === '"' || ch === "'" || ch === '`') {
      state.quote = ch;
      return true;
    }
    return false;
  }
  if (state.escaped) {
    state.escaped = false;
    return true;
  }
  if (ch === '\\') {
    state.escaped = true;
    return true;
  }
  if (ch === state.quote) state.quote = '';
  return true;
}

function findMatchingDelimiter(
  source: string,
  openIndex: number,
  openChar: '{' | '[',
  closeChar: '}' | ']',
  maxSpan: number,
): number {
  const limit = Math.min(source.length, openIndex + maxSpan);
  const state: ScanQuoteState = { quote: '', escaped: false };
  let depth = 1;
  for (let i = openIndex + 1; i < limit; i += 1) {
    const ch = source.charAt(i);
    if (stepQuoteState(ch, state)) continue;
    if (ch === openChar) depth += 1;
    if (ch === closeChar) depth -= 1;
    if (depth === 0) return i;
  }
  return -1;
}

function flattenTopLevelProps(body: string): string {
  const state: ScanQuoteState = { quote: '', escaped: false };
  const chunks: string[] = [];
  let depth = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body.charAt(i);
    const quoted = stepQuoteState(ch, state);
    if (quoted && depth === 0) chunks.push(ch);
    if (quoted) continue;
    if (ch === '{' || ch === '[') {
      depth += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) chunks.push(ch);
  }
  return chunks.join('');
}

function scanParamsBlocks(jsSource: string): ParamsBlock[] {
  const blocks: ParamsBlock[] = [];
  PARAMS_START_RE.lastIndex = 0;
  let match = PARAMS_START_RE.exec(jsSource);
  while (match !== null) {
    const openBrace = match.index + match[0].length - 1;
    const closeBrace = findMatchingDelimiter(jsSource, openBrace, '{', '}', MAX_PARAMS_SCAN);
    if (closeBrace !== -1) {
      blocks.push({ openBrace, closeBrace, body: jsSource.slice(openBrace + 1, closeBrace) });
    }
    match = PARAMS_START_RE.exec(jsSource);
  }
  return blocks;
}

function findEnclosingOpenBrace(source: string, windowStart: number, blockStart: number): number {
  const stack: number[] = [];
  const state: ScanQuoteState = { quote: '', escaped: false };
  for (let i = windowStart; i < blockStart; i += 1) {
    const ch = source.charAt(i);
    if (stepQuoteState(ch, state)) continue;
    if (ch === '{') stack.push(i);
    if (ch === '}' && stack.length > 0) stack.pop();
  }
  return stack.length > 0 ? (stack[stack.length - 1] ?? -1) : -1;
}

function resolveContextSlice(
  jsSource: string,
  block: ParamsBlock,
  prevEnd: number,
  nextStart: number,
): string {
  const scanBackStart = Math.max(prevEnd, block.openBrace - MAX_CONTEXT_BACK);
  const enclosingStart = findEnclosingOpenBrace(jsSource, scanBackStart, block.openBrace);
  if (enclosingStart !== -1) {
    const enclosingEnd = findMatchingDelimiter(jsSource, enclosingStart, '{', '}', MAX_CONTEXT_BACK + MAX_CONTEXT_FORWARD);
    if (enclosingEnd !== -1) return jsSource.slice(enclosingStart, enclosingEnd + 1);
  }
  const fallbackStart = Math.max(prevEnd, block.openBrace - 4096);
  const fallbackEnd = Math.min(nextStart, block.closeBrace + 4096);
  return jsSource.slice(fallbackStart, fallbackEnd);
}

function extractArgNamesFromArray(arraySlice: string, out: Set<string>): void {
  const state: ScanQuoteState = { quote: '', escaped: false };
  const prefix = DEFAULT_WIRE_PROFILE.relayFlagPrefix;
  for (let i = 0; i < arraySlice.length; i += 1) {
    const ch = arraySlice.charAt(i);
    if (stepQuoteState(ch, state) || ch !== '{') continue;
    const closeIdx = findMatchingDelimiter(arraySlice, i, '{', '}', MAX_PARAMS_SCAN);
    if (closeIdx === -1) break;
    const flat = flattenTopLevelProps(arraySlice.slice(i + 1, closeIdx));
    const kindMatch = ARG_KIND_RE.exec(flat);
    const nameMatch = PROP_NAME_RE.exec(flat);
    const argName = nameMatch?.[1];
    const validKind = kindMatch === null || kindMatch[1] === 'LocalArgument';
    if (validKind && argName !== undefined && !isForbiddenKey(argName) && !argName.startsWith(prefix)) {
      out.add(argName);
    }
    i = closeIdx;
  }
}

function extractNearbyArguments(contextSlice: string): string[] | undefined {
  const argNames = new Set<string>();
  ARG_DEFS_START_RE.lastIndex = 0;
  let match = ARG_DEFS_START_RE.exec(contextSlice);
  while (match !== null) {
    const openBracket = match.index + match[0].length - 1;
    const closeBracket = findMatchingDelimiter(contextSlice, openBracket, '[', ']', MAX_ARG_SCAN);
    if (closeBracket !== -1) {
      extractArgNamesFromArray(contextSlice.slice(openBracket + 1, closeBracket), argNames);
    }
    match = ARG_DEFS_START_RE.exec(contextSlice);
  }
  return argNames.size > 0 ? [...argNames].sort() : undefined;
}

/** Scans JS bundle text for Relay `params:{...}` operation descriptors and local `argumentDefinitions`. */
export function harvestFromBundleText(
  jsSource: string,
  baseOperations?: Readonly<Record<string, OperationSpec>>,
): Record<string, Partial<OperationSpec>> {
  const operations: Record<string, Partial<OperationSpec>> = {};
  const blocks = scanParamsBlocks(jsSource);
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (block === undefined) continue;
    const flat = flattenTopLevelProps(block.body);
    const id = PROP_ID_RE.exec(flat)?.[1];
    const name = PROP_NAME_RE.exec(flat)?.[1];
    if (id === undefined || name === undefined || isForbiddenKey(name)) continue;

    const kindRaw = PROP_KIND_RE.exec(flat)?.[1];
    const kind: OperationKind | undefined = kindRaw === 'query' || kindRaw === 'mutation' ? kindRaw : undefined;
    const prevEnd = i > 0 ? (blocks[i - 1]?.closeBrace ?? 0) + 1 : 0;
    const nextStart = i + 1 < blocks.length ? (blocks[i + 1]?.openBrace ?? jsSource.length) : jsSource.length;
    const argumentNames = extractNearbyArguments(resolveContextSlice(jsSource, block, prevEnd, nextStart));
    const key = resolveHarvestOperationKey(name, baseOperations, 'web');
    if (isForbiddenKey(key)) continue;

    const entry: Partial<OperationSpec> = {
      friendlyName: name,
      ...(kind !== undefined ? { kind } : {}),
      docId: id,
      ...(argumentNames !== undefined ? { argumentNames } : {}),
    };
    operations[key] = mergeHarvestedSpecs(operations[key], entry);
  }
  return operations;
}

async function collectBundleFiles(dirPath: string): Promise<string[]> {
  const entries = await readdir(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectBundleFiles(fullPath)));
      continue;
    }
    if (entry.isFile() && JS_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      files.push(fullPath);
    }
  }
  return files;
}

function mergeExtractedOps(
  target: Record<string, Partial<OperationSpec>>,
  extracted: Record<string, Partial<OperationSpec>>,
): void {
  for (const [key, spec] of Object.entries(extracted)) {
    if (!isForbiddenKey(key)) target[key] = mergeHarvestedSpecs(target[key], spec);
  }
}

/** Recursively scans `.js`, `.mjs`, and `.cjs` bundle chunks under `dirPath` into an `OverrideDocument`. */
export async function harvestFromBundleDir(
  dirPath: string,
  baseOperations?: Readonly<Record<string, OperationSpec>>,
  now: () => Date = () => new Date(),
): Promise<OverrideDocument> {
  const files = await collectBundleFiles(dirPath);
  const operations: Record<string, Partial<OperationSpec>> = {};
  for (const filePath of files) {
    const content = await readFile(filePath, 'utf8');
    mergeExtractedOps(operations, harvestFromBundleText(content, baseOperations));
  }
  return {
    schemaVersion: 1,
    updatedAt: now().toISOString(),
    operations,
  };
}
