const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/** Narrows an unknown value to a non-null, non-array record object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return true;
}

/** Returns true when a key is unsafe for dynamic property assignment or lookup. */
export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

/** Throws an Error when the supplied object key can trigger prototype pollution. */
export function assertSafeKey(key: string): void {
  if (isForbiddenKey(key)) {
    throw new Error(`Forbidden object key: ${key}`);
  }
}

/** Reads an own string property from a record, guarding against unsafe keys. */
export function readString(record: Record<string, unknown>, key: string): string | undefined {
  if (isForbiddenKey(key) || !Object.hasOwn(record, key)) {
    return undefined;
  }
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

/** Reads an own finite number property from a record without string coercion. */
export function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  if (isForbiddenKey(key) || !Object.hasOwn(record, key)) {
    return undefined;
  }
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Coerces finite numbers and trimmed numeric strings; returns undefined otherwise. */
export function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}
