import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isRecord } from '../../src/core/utils/guard.js';
import { loadRegistryDirectory } from '../../src/registry/manifest-loader.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import { validateRegistryBundle } from '../../src/registry/validator.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ANY_TYPE_PATTERN = /:\s*any\b|\bas\s+any\b/;
const OBFUSCATION_PATTERN = /\batob\s*\(/;
const MAX_SOURCE_LINES = 350;
const APPROVED_DEPENDENCIES = ['axios', 'form-data', 'https-proxy-agent', 'socks-proxy-agent'];

async function walkFiles(dirPath: string): Promise<string[]> {
  if (!existsSync(dirPath)) return [];
  const entries = await readdir(dirPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(fullPath)));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

function toPosixRelative(filePath: string): string {
  return relative(PACKAGE_ROOT, filePath).replace(/\\/g, '/');
}

function findLineMatches(content: string, pattern: RegExp, relPath: string): string[] {
  const hits: string[] = [];
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const match = pattern.exec(line);
    if (match !== null) {
      hits.push(`${relPath}:${index + 1} (${match[0]})`);
    }
  }
  return hits;
}

describe('package hygiene and bundled registry integrity', () => {
  it('enforces per-file LOC ceiling, strict typing, zero console.log in api/client/core/registry/domains/mobile/e2ee/index, and zero obfuscation', async () => {
    const srcTsFiles = (await walkFiles(join(PACKAGE_ROOT, 'src'))).filter((filePath) =>
      filePath.endsWith('.ts'),
    );
    expect(srcTsFiles.length).toBeGreaterThan(0);

    const locViolations: string[] = [];
    const anyViolations: string[] = [];
    const consoleViolations: string[] = [];
    const obfuscationViolations: string[] = [];

    for (const filePath of srcTsFiles) {
      const relPath = toPosixRelative(filePath);
      const content = await readFile(filePath, 'utf8');
      const lineCount = content.split(/\r?\n/).length;
      if (lineCount > MAX_SOURCE_LINES) {
        locViolations.push(`${relPath} (${lineCount} lines > ${MAX_SOURCE_LINES})`);
      }

      anyViolations.push(...findLineMatches(content, ANY_TYPE_PATTERN, relPath));
      obfuscationViolations.push(...findLineMatches(content, OBFUSCATION_PATTERN, relPath));

      if (
        relPath.startsWith('src/api/') ||
        relPath === 'src/client.ts' ||
        relPath.startsWith('src/core/') ||
        relPath.startsWith('src/registry/') ||
        relPath.startsWith('src/domains/') ||
        relPath.startsWith('src/mobile/') ||
        relPath.startsWith('src/e2ee/') ||
        relPath === 'src/index.ts'
      ) {
        consoleViolations.push(...findLineMatches(content, /\bconsole\.log\s*\(/, relPath));
      }
    }

    expect(locViolations).toEqual([]);
    expect(anyViolations).toEqual([]);
    expect(consoleViolations).toEqual([]);
    expect(obfuscationViolations).toEqual([]);
  });

  it('locks package.json runtime dependencies strictly to the four approved packages', async () => {
    const pkgRaw: unknown = JSON.parse(await readFile(join(PACKAGE_ROOT, 'package.json'), 'utf8'));
    expect(isRecord(pkgRaw)).toBe(true);
    const deps = isRecord(pkgRaw) ? pkgRaw['dependencies'] : undefined;
    expect(isRecord(deps)).toBe(true);
    expect(isRecord(deps) ? Object.keys(deps).sort() : []).toEqual(APPROVED_DEPENDENCIES);
  });

  it('validates the bundled registry directory with zero errors and zero warnings', async () => {
    const registryDir = join(PACKAGE_ROOT, 'registry');
    const bundle = await loadRegistryDirectory(registryDir);
    const issues = validateRegistryBundle(bundle);
    const errors = issues.filter((issue) => issue.severity === 'error');
    const warnings = issues.filter((issue) => issue.severity === 'warning');

    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(bundle.presets['relay.core']).toBeDefined();
    expect(Object.keys(bundle.operations).length).toBeGreaterThanOrEqual(5);
  });

  it('resolves bundled web and mobile operations via zero-argument OperationRegistry.create()', async () => {
    const registry = await OperationRegistry.create();
    const webOp = registry.resolve('feed.listItems');
    expect(webOp.source).toBe('bundled');
    expect(webOp.docId).toBe('1000000000000010');

    const mobileOp = registry.resolve('mobile.feedCreateItem');
    expect(mobileOp.source).toBe('bundled');
    expect(mobileOp.clientDocId).toBe('2000000000000001');
  });
});
