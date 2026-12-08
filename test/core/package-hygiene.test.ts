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
const OBFUSCATION_PATTERN = /\batob\s*\(/;
const LATIN_DIACRITIC_RE = /[\u00C0-\u024F\u1E00-\u1EFF]/;
const PRIVATE_IPV4_RE =
  /\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/;
const RELATIVE_MD_LINK_RE = /\[[^\]]+\]\((?!https?:|mailto:|#)([^)#]+)(?:#[^)]+)?\)/g;
const OPTIONAL_PEER_STATIC_IMPORT_RE =
  /^\s*import\s+[^;]*\bfrom\s*['"](?:libsignal|ws|fluent-ffmpeg|ffmpeg-static)['"]/m;
const E2EE_ONLY_PEER_RE = /\blibsignal\b|['"]ws['"]/;
// Soft guideline is ~500 LOC per source file; hard ceiling allows modest overflow for cohesive modules.
const TARGET_SOURCE_LINES = 500;
const MAX_SOURCE_LINES = 550;
const APPROVED_DEPENDENCIES = ['axios', 'form-data', 'https-proxy-agent', 'socks-proxy-agent'];
const ROOT_DOC_FILES = ['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md'];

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

async function collectDocFiles(): Promise<string[]> {
  const docsDirFiles = await walkFiles(join(PACKAGE_ROOT, 'docs'));
  const rootDocs = ROOT_DOC_FILES.map((name) => join(PACKAGE_ROOT, name)).filter((filePath) =>
    existsSync(filePath),
  );
  return [...docsDirFiles, ...rootDocs];
}

describe('package hygiene and bundled registry integrity', () => {
  it(`enforces ~${TARGET_SOURCE_LINES} LOC soft guideline (hard ceiling ${MAX_SOURCE_LINES}) and zero obfuscation`, async () => {
    const srcTsFiles = (await walkFiles(join(PACKAGE_ROOT, 'src'))).filter((filePath) =>
      filePath.endsWith('.ts'),
    );
    expect(srcTsFiles.length).toBeGreaterThan(0);

    const locViolations: string[] = [];
    const obfuscationViolations: string[] = [];

    for (const filePath of srcTsFiles) {
      const relPath = toPosixRelative(filePath);
      const content = await readFile(filePath, 'utf8');
      const lineCount = content.split(/\r?\n/).length;
      if (lineCount > MAX_SOURCE_LINES) {
        locViolations.push(`${relPath} (${lineCount} lines > ${MAX_SOURCE_LINES})`);
      }
      obfuscationViolations.push(...findLineMatches(content, OBFUSCATION_PATTERN, relPath));
    }

    expect(locViolations).toEqual([]);
    expect(obfuscationViolations).toEqual([]);
  });

  it('contains zero Latin diacritics and zero private IPv4 literals across source, tests, docs, and package.json', async () => {
    const srcFiles = await walkFiles(join(PACKAGE_ROOT, 'src'));
    const testFiles = await walkFiles(join(PACKAGE_ROOT, 'test'));
    const docFiles = await collectDocFiles();
    const textTargets = [...srcFiles, ...testFiles, ...docFiles].filter((filePath) =>
      /\.(?:ts|json|md)$/.test(filePath),
    );
    const ipTargets = [...textTargets, join(PACKAGE_ROOT, 'package.json')].filter((filePath) =>
      existsSync(filePath),
    );

    const diacriticHits: string[] = [];
    for (const filePath of textTargets) {
      const content = await readFile(filePath, 'utf8');
      diacriticHits.push(...findLineMatches(content, LATIN_DIACRITIC_RE, toPosixRelative(filePath)));
    }

    const privateIpHits: string[] = [];
    for (const filePath of ipTargets) {
      const content = await readFile(filePath, 'utf8');
      privateIpHits.push(...findLineMatches(content, PRIVATE_IPV4_RE, toPosixRelative(filePath)));
    }

    expect(diacriticHits).toEqual([]);
    expect(privateIpHits).toEqual([]);
  });

  it('keeps markdown documentation free of broken relative links', async () => {
    const docFiles = (await collectDocFiles()).filter((filePath) => filePath.endsWith('.md'));
    const brokenLinks: string[] = [];

    for (const filePath of docFiles) {
      const content = await readFile(filePath, 'utf8');
      RELATIVE_MD_LINK_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = RELATIVE_MD_LINK_RE.exec(content)) !== null) {
        const relTarget = match[1];
        if (relTarget === undefined || relTarget.length === 0) continue;
        if (!existsSync(resolve(dirname(filePath), relTarget))) {
          brokenLinks.push(`${toPosixRelative(filePath)} -> ${relTarget}`);
        }
      }
    }

    expect(brokenLinks).toEqual([]);
  });

  it('isolates optional peer dependencies in dist/ artifacts when built', async () => {
    const distDir = join(PACKAGE_ROOT, 'dist');
    if (!existsSync(distDir)) return;

    const distFiles = await walkFiles(distDir);
    const leakedPeerFiles: string[] = [];
    const staticDtsImports: string[] = [];

    for (const filePath of distFiles) {
      const rel = toPosixRelative(filePath);
      const isRootOrMobile =
        /^dist\/index\.(?:js|cjs|d\.ts|d\.cts)$/.test(rel) ||
        /^dist\/mobile\/.*\.(?:js|cjs|d\.ts|d\.cts)$/.test(rel);
      const isDts = /\.d\.c?ts$/.test(rel);
      if (!isRootOrMobile && !isDts) continue;

      const content = await readFile(filePath, 'utf8');
      if (isRootOrMobile && E2EE_ONLY_PEER_RE.test(content)) {
        leakedPeerFiles.push(rel);
      }
      if (isDts && OPTIONAL_PEER_STATIC_IMPORT_RE.test(content)) {
        staticDtsImports.push(rel);
      }
    }

    expect(leakedPeerFiles).toEqual([]);
    expect(staticDtsImports).toEqual([]);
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
