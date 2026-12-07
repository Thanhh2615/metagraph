import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { MetaGraphError } from '../../core/protocol/errors.js';
import { getMimeType } from '../../core/utils/mime.js';
import { requireNonEmpty } from '../_shared/context.js';
import type { MediaFileGuardOptions, SafeMediaFile } from './types.js';

/** Default maximum allowed local media file size (512 MiB). */
export const DEFAULT_MAX_MEDIA_BYTES = 512 * 1024 * 1024;

function validationError(message: string, cause?: unknown): MetaGraphError {
  return new MetaGraphError({
    category: 'validation',
    message,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function normalizeMaxBytes(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_MEDIA_BYTES;
  if (!Number.isFinite(value) || value <= 0) {
    throw validationError('maxBytes must be a positive finite number');
  }
  return Math.floor(value);
}

async function inspectInitialStats(resolvedPath: string): Promise<Stats> {
  let info: Stats;
  try {
    info = await lstat(resolvedPath);
  } catch (error: unknown) {
    throw validationError(`Media file is not accessible: ${resolvedPath}`, error);
  }
  if (info.isSymbolicLink()) {
    throw validationError('Symbolic links are not allowed for media uploads');
  }
  if (!info.isFile()) {
    throw validationError('Media path must reference a regular file');
  }
  return info;
}

function assertSizePolicy(size: number, maxBytes: number, allowEmpty: boolean): void {
  if (!allowEmpty && size === 0) {
    throw validationError('Media file must not be empty');
  }
  if (size > maxBytes) {
    throw validationError(`Media file size (${size}) exceeds maxBytes limit (${maxBytes})`);
  }
}

function assertMimeAllowed(mimeType: string, allowedPrefixes?: readonly string[]): void {
  if (allowedPrefixes === undefined || allowedPrefixes.length === 0) return;
  const matched = allowedPrefixes.some((prefix) => mimeType.startsWith(prefix));
  if (!matched) {
    throw validationError(`Unsupported media MIME type '${mimeType}'`);
  }
}

async function readVerifiedBytes(resolvedPath: string, expectedSize: number, maxBytes: number): Promise<Buffer> {
  const handle = await open(resolvedPath, 'r');
  try {
    const fdStat = await handle.stat();
    if (!fdStat.isFile() || fdStat.size !== expectedSize) {
      throw validationError('Media file changed during validation (TOCTOU size mismatch)');
    }
    const bytes = await handle.readFile();
    if (bytes.byteLength !== expectedSize || bytes.byteLength > maxBytes) {
      throw validationError('Media file byte length changed during read');
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

/**
 * Splits a legacy `path|caption` specifier into a clean file path and optional caption.
 * Rejects empty paths cleanly with `MetaGraphError('validation')`.
 */
export function parseMediaCaptionSpec(rawSpec: string): { readonly filePath: string; readonly caption?: string } {
  const trimmed = requireNonEmpty(rawSpec, 'filePath');
  const sepIndex = trimmed.indexOf('|');
  if (sepIndex < 0) return { filePath: trimmed };
  const filePath = requireNonEmpty(trimmed.slice(0, sepIndex), 'filePath');
  const caption = trimmed.slice(sepIndex + 1).trim();
  return { filePath, ...(caption.length > 0 ? { caption } : {}) };
}

/**
 * Safely reads a local media file with `lstat` symlink rejection, max size cap,
 * TOCTOU handle size verification, SHA-256 digest calculation, and MIME resolution.
 */
export async function readSafeMediaFile(
  filePath: string,
  options?: MediaFileGuardOptions,
): Promise<SafeMediaFile> {
  const cleanPath = requireNonEmpty(filePath, 'filePath');
  const resolvedPath = resolve(cleanPath);
  const maxBytes = normalizeMaxBytes(options?.maxBytes);
  const allowEmpty = options?.allowEmpty === true;

  const initialStat = await inspectInitialStats(resolvedPath);
  assertSizePolicy(initialStat.size, maxBytes, allowEmpty);

  const mimeType = getMimeType(resolvedPath);
  assertMimeAllowed(mimeType, options?.allowedMimePrefixes);

  const bytes = await readVerifiedBytes(resolvedPath, initialStat.size, maxBytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');

  return {
    path: resolvedPath,
    fileName: basename(resolvedPath),
    extension: extname(resolvedPath).replace(/^\./, '').toLowerCase(),
    mimeType,
    size: bytes.byteLength,
    sha256,
    bytes,
  };
}
