import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { MetaGraphError } from '../core/protocol/errors.js';
import { isRecord, readString } from '../core/utils/guard.js';
import { DEFAULT_MOBILE_PROFILE, type MobileWireProfile } from './profile.js';
import type { MobileDeviceProfile, MobileUserAgentOptions } from './types.js';

const DEFAULT_DENSITY = 3;
const DEFAULT_WIDTH = 1080;
const DEFAULT_HEIGHT = 1920;

function validationError(message: string, cause?: unknown): MetaGraphError {
  return new MetaGraphError({
    category: 'validation',
    message,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function parseSimBrands(raw: unknown, index: number): readonly string[] | null {
  if (raw === null) return null;
  if (!Array.isArray(raw)) {
    throw validationError(`Device entry at index ${index} must have countrySimBrands as null or string[]`);
  }
  const brands: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw validationError(`Device entry at index ${index} contains an invalid SIM brand`);
    }
    brands.push(item.trim());
  }
  return brands;
}

function parseDeviceEntry(entry: unknown, index: number): MobileDeviceProfile {
  if (!isRecord(entry)) {
    throw validationError(`Device entry at index ${index} must be a plain object`);
  }
  const brand = readString(entry, 'brand')?.trim();
  const model = readString(entry, 'model')?.trim();
  if (!brand || !model) {
    throw validationError(`Device entry at index ${index} requires non-empty brand and model`);
  }
  if (!Object.hasOwn(entry, 'countrySimBrands')) {
    throw validationError(`Device entry at index ${index} is missing countrySimBrands`);
  }
  return {
    countrySimBrands: parseSimBrands(entry['countrySimBrands'], index),
    brand,
    model,
  };
}

/**
 * Lazily reads and validates a JSON device catalog from disk.
 * Zero device catalog bytes are embedded in the compiled JavaScript bundle.
 */
export async function loadDeviceCatalog(filePath: string): Promise<readonly MobileDeviceProfile[]> {
  const trimmed = typeof filePath === 'string' ? filePath.trim() : '';
  if (trimmed.length === 0) {
    throw validationError('Device catalog filePath must not be empty');
  }
  const resolvedPath = resolve(trimmed);
  let rawText: string;
  try {
    rawText = await readFile(resolvedPath, 'utf8');
  } catch (error: unknown) {
    throw validationError(`Failed to read device catalog '${resolvedPath}'`, error);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error: unknown) {
    throw validationError(`Malformed JSON in device catalog '${resolvedPath}'`, error);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw validationError('Device catalog must be a non-empty JSON array');
  }
  return parsed.map((entry, index) => parseDeviceEntry(entry, index));
}

/** Selects a device profile from a non-empty catalog using an optional deterministic RNG in `[0, 1)`. */
export function pickRandomDevice(
  catalog: readonly MobileDeviceProfile[],
  rng: () => number = Math.random,
): MobileDeviceProfile {
  if (catalog.length === 0) {
    throw validationError('Device catalog must not be empty');
  }
  const sample = rng();
  if (typeof sample !== 'number' || !Number.isFinite(sample)) {
    throw validationError('RNG sample must be a finite number');
  }
  const clamped = Math.min(catalog.length - 1, Math.max(0, Math.floor(sample * catalog.length)));
  const selected = catalog[clamped];
  if (selected === undefined) {
    throw validationError('Failed to select a device profile from catalog');
  }
  return selected;
}

function resolveSegment(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || /[;\r\n[\]]/.test(trimmed)) {
    throw validationError(`Invalid mobile user-agent segment for ${fieldName}`);
  }
  return trimmed;
}

/** Generates a bracket-delimited mobile User-Agent string parameterized by `MobileWireProfile`. */
export function generateMobileUserAgent(
  device: MobileDeviceProfile,
  profile: MobileWireProfile = DEFAULT_MOBILE_PROFILE,
  locale?: string,
  options?: MobileUserAgentOptions,
): string {
  const brand = resolveSegment(device.brand, 'brand');
  const model = resolveSegment(device.model, 'model');
  const activeLocale = resolveSegment(locale ?? profile.defaultLocale, 'locale');
  const rawCarrier = options?.carrier ?? device.countrySimBrands?.[0] ?? profile.defaultCarrier;
  const carrier = resolveSegment(rawCarrier, 'carrier');
  const density = options?.density ?? DEFAULT_DENSITY;
  const width = options?.width ?? DEFAULT_WIDTH;
  const height = options?.height ?? DEFAULT_HEIGHT;
  const t = profile.uaTokens;

  const parts = [
    `${t.appName}/${profile.clientName}`,
    `${t.appVersion}/${profile.apiVersion}`,
    `${t.buildVersion}/${profile.appBuildVersion}`,
    `${t.displayMetrics}/{density=${density},width=${width},height=${height}}`,
    `${t.locale}/${activeLocale}`,
    `${t.rev}/0`,
    `${t.carrier}/${carrier}`,
    `${t.manufacturer}/${brand}`,
    `${t.brand}/${brand}`,
    `${t.packageName}/${profile.packageName}`,
    `${t.device}/${model}`,
    `${t.systemVersion}/${profile.osVersion}`,
    `${t.extraOp}/1`,
    `${t.cpuAbi}/x86_64:arm64-v8a`,
  ];
  return `[${parts.join(';')};]`;
}
