import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_WIRE_PROFILE, mergeWireProfile } from '../../src/core/protocol/wire-profile.js';
import { harvestFromBundleDir, harvestFromBundleText } from '../../src/cli/bundle-harvester.js';
import { formatDiffReport, formatValidationReport } from '../../src/cli/format.js';
import { harvestFromHar } from '../../src/cli/har-harvester.js';
import { type CliIo, runCli } from '../../src/cli/index.js';
import { diffManifests } from '../../src/cli/manifest-diff.js';
import { writeJsonAtomic } from '../../src/registry/manifest-loader.js';
import type { OperationSpec, OverrideDocument } from '../../src/registry/types.js';
import { validateOverrideDocument } from '../../src/registry/validator.js';

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures', import.meta.url));
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('metagraph CLI har-harvester', () => {
  it('extracts operations, relay flags, and sorted argumentNames from HAR while completely redacting secrets', async () => {
    const rawHar: unknown = JSON.parse(await readFile(join(FIXTURES_DIR, 'sample.har'), 'utf8'));
    const baseOperations: Record<string, OperationSpec> = {
      'posts.create': {
        friendlyName: 'SamplePostCreateMutation',
        kind: 'mutation',
        docId: '000001',
      },
    };

    const doc = harvestFromHar(rawHar, {
      baseOperations,
      now: () => new Date('2026-12-06T12:00:00.000Z'),
    });

    expect(doc.schemaVersion).toBe(1);
    expect(doc.updatedAt).toBe('2026-12-06T12:00:00.000Z');
    expect(Object.keys(doc.operations).sort()).toEqual([
      'posts.create',
      'unmapped.SampleProfileQuery',
    ]);

    expect(doc.operations['posts.create']).toEqual({
      friendlyName: 'SamplePostCreateMutation',
      docId: '112233445566',
      flagOverrides: {
        __relay_internal__pv__IsWorkUserrelayprovider: false,
      },
      argumentNames: ['count', 'input'],
    });

    expect(doc.operations['unmapped.SampleProfileQuery']).toEqual({
      friendlyName: 'SampleProfileQuery',
      docId: '778899001122',
      flagOverrides: {
        __relay_internal__pv__EnableCompact: true,
      },
      argumentNames: ['userId'],
    });

    const serialized = JSON.stringify(doc);
    expect(serialized).not.toContain('TOP_SECRET_COOKIE');
    expect(serialized).not.toContain('TOP_SECRET_TOKEN');
    expect(serialized).not.toContain('SECRET_CSRF');
    expect(serialized).not.toContain('SUPER_SECRET_PASSWORD');
    expect(serialized).not.toContain('999');

    expect(() => validateOverrideDocument(doc)).not.toThrow();
  });

  it('parses JSON postData bodies and ignores malformed entries or forbidden keys defensively', () => {
    const profile = mergeWireProfile({
      paths: { graphql: '/graphql' },
      formKeys: {
        docId: 'op_doc_id',
        friendlyName: 'op_friendly_name',
        variables: 'variables',
      },
      relayFlagPrefix: '__relay_internal__pv__',
    });

    const harPayload = {
      log: {
        entries: [
          null,
          { request: { method: 'GET', url: 'https://example.test/graphql' } },
          {
            request: {
              method: 'POST',
              url: 'https://example.test/graphql',
              postData: {
                mimeType: 'application/json',
                text: '{"op_doc_id":"555666","op_friendly_name":"CustomJsonQuery","variables":{"__proto__":{"bad":true},"__relay_internal__pv__FlagA":"enabled","__relay_internal__pv__NestedObj":{"ignore":true},"secretToken":"DO_NOT_LEAK","cursor":"abc"}}',
              },
            },
          },
        ],
      },
    };

    const doc = harvestFromHar(harPayload, {
      profile,
      now: () => new Date('2026-12-06T12:00:00.000Z'),
    });

    expect(doc.operations['unmapped.CustomJsonQuery']).toEqual({
      friendlyName: 'CustomJsonQuery',
      docId: '555666',
      flagOverrides: {
        __relay_internal__pv__FlagA: 'enabled',
      },
      argumentNames: ['cursor', 'secretToken'],
    });
    expect(JSON.stringify(doc)).not.toContain('DO_NOT_LEAK');
    expect(() => validateOverrideDocument(doc)).not.toThrow();
  });

  it('disambiguates cross-channel operations by origin/callerClass and rejects unsafe numeric docId', () => {
    const baseOperations: Record<string, OperationSpec> = {
      'mobile.composerStoryCreateMutation': {
        friendlyName: 'ComposerStoryCreateMutation',
        kind: 'mutation',
        docId: '111',
        channel: 'mobile',
      },
      'posts.composerStoryCreateMutation': {
        friendlyName: 'ComposerStoryCreateMutation',
        kind: 'mutation',
        docId: '222',
        channel: 'web',
      },
      'business.composerStoryCreateMutation': {
        friendlyName: 'ComposerStoryCreateMutation',
        kind: 'mutation',
        docId: '333',
        channel: 'business',
      },
    };

    const webHar = {
      log: {
        entries: [
          {
            request: {
              method: 'POST',
              url: `${DEFAULT_WIRE_PROFILE.origins.web}${DEFAULT_WIRE_PROFILE.paths.graphql}`,
              postData: {
                mimeType: 'application/x-www-form-urlencoded',
                text: 'doc_id=999111&req_friendly_name=ComposerStoryCreateMutation&req_caller_class=RelayModern',
              },
            },
          },
          {
            request: {
              method: 'POST',
              url: `${DEFAULT_WIRE_PROFILE.origins.business}${DEFAULT_WIRE_PROFILE.paths.graphql}`,
              postData: {
                mimeType: 'application/x-www-form-urlencoded',
                text: 'doc_id=999222&req_friendly_name=ComposerStoryCreateMutation&req_caller_class=RelayModern',
              },
            },
          },
          {
            request: {
              method: 'POST',
              url: `${DEFAULT_WIRE_PROFILE.origins.web}${DEFAULT_WIRE_PROFILE.paths.graphql}`,
              postData: {
                mimeType: 'application/json',
                text: '{"doc_id":25461877203450505,"req_friendly_name":"UnsafeNumericQuery"}',
              },
            },
          },
        ],
      },
    };

    const doc = harvestFromHar(webHar, { baseOperations });
    expect(doc.operations['posts.composerStoryCreateMutation']?.docId).toBe('999111');
    expect(doc.operations['business.composerStoryCreateMutation']?.docId).toBe('999222');
    expect(doc.operations['mobile.composerStoryCreateMutation']).toBeUndefined();
    expect(doc.operations['unmapped.UnsafeNumericQuery']?.docId).toBeUndefined();

    const bundleOps = harvestFromBundleText(
      'const m={params:{id:"888777",name:"ComposerStoryCreateMutation",operationKind:"mutation"}};',
      baseOperations,
    );
    expect(bundleOps['posts.composerStoryCreateMutation']?.docId).toBe('888777');
    expect(bundleOps['mobile.composerStoryCreateMutation']).toBeUndefined();
  });
});

describe('metagraph CLI bundle-harvester', () => {
  it('scans JS chunks for params blocks in any key order and extracts nearby LocalArgument names', () => {
    const js = [
      'const a={operation:{argumentDefinitions:[{kind:"LocalArgument",name:"feedId"},{kind:"LocalArgument",name:"__relay_internal__pv__Skip"},{kind:"RootArgument",name:"viewer"}]},params:{operationKind:"query",metadata:{id:"000",name:"Wrong"},name:"FeedAltQuery",id:"4455667788"}};',
      'const b={params:{id:"112200",name:"CreateItemMutation"},argumentDefinitions:[{name:"title",kind:"LocalArgument"}]};',
    ].join('\n');

    const baseOperations: Record<string, OperationSpec> = {
      'feed.alt': {
        friendlyName: 'FeedAltQuery',
        kind: 'query',
        docId: '1',
      },
    };

    const ops = harvestFromBundleText(js, baseOperations);
    expect(ops['feed.alt']).toEqual({
      friendlyName: 'FeedAltQuery',
      kind: 'query',
      docId: '4455667788',
      argumentNames: ['feedId'],
    });
    expect(ops['unmapped.CreateItemMutation']).toEqual({
      friendlyName: 'CreateItemMutation',
      docId: '112200',
      argumentNames: ['title'],
    });
  });

  it('recursively harvests .js/.mjs/.cjs bundles under a directory including sample-bundle.js', async () => {
    const dir = await makeTempDir('metagraph-bundle-');
    const nested = join(dir, 'chunks', 'sub');
    await mkdir(nested, { recursive: true });
    await writeFile(join(dir, 'sample-bundle.js'), await readFile(join(FIXTURES_DIR, 'sample-bundle.js'), 'utf8'), 'utf8');
    await writeFile(
      join(nested, 'extra.mjs'),
      'export const m={params:{id:"5544332211",name:"NestedChunkQuery",operationKind:"query",metadata:{}}};',
      'utf8',
    );
    await writeFile(
      join(nested, 'ignored.txt'),
      'const x={params:{id:"99999999",name:"ShouldIgnoreQuery",operationKind:"query"}};',
      'utf8',
    );

    const doc = await harvestFromBundleDir(dir, undefined, () => new Date('2026-12-06T13:00:00.000Z'));
    expect(doc.schemaVersion).toBe(1);
    expect(doc.updatedAt).toBe('2026-12-06T13:00:00.000Z');
    expect(doc.operations['unmapped.SampleFeedQuery']).toEqual({
      friendlyName: 'SampleFeedQuery',
      kind: 'query',
      docId: '9988776655443322',
      argumentNames: ['count', 'cursor'],
    });
    expect(doc.operations['unmapped.SampleCommentMutation']).toEqual({
      friendlyName: 'SampleCommentMutation',
      kind: 'mutation',
      docId: '1234509876',
      argumentNames: ['input'],
    });
    expect(doc.operations['unmapped.NestedChunkQuery']).toEqual({
      friendlyName: 'NestedChunkQuery',
      kind: 'query',
      docId: '5544332211',
    });
    expect(doc.operations['unmapped.ShouldIgnoreQuery']).toBeUndefined();
    expect(() => validateOverrideDocument(doc)).not.toThrow();
  });
});

describe('metagraph CLI manifest-diff', () => {
  it('detects changedDocIds, changedFlags, added/removed args, unmappedOperations, and unchangedCount', () => {
    const base: Record<string, OperationSpec> = {
      'posts.feed': {
        friendlyName: 'FeedQuery',
        kind: 'query',
        docId: '100',
        flagOverrides: {
          __relay_internal__pv__Keep: true,
          __relay_internal__pv__Toggle: false,
          __relay_internal__pv__Removed: 'old',
        },
        argumentNames: ['count', 'legacyArg'],
      },
      'posts.unchanged': {
        friendlyName: 'StaticQuery',
        kind: 'query',
        docId: '200',
        flagOverrides: { __relay_internal__pv__Stable: 1 },
        argumentNames: ['id'],
      },
    };

    const candidate: OverrideDocument = {
      schemaVersion: 1,
      updatedAt: '2026-12-06T14:00:00.000Z',
      operations: {
        'posts.feed': {
          friendlyName: 'FeedQuery',
          docId: '101',
          flagOverrides: {
            __relay_internal__pv__Keep: true,
            __relay_internal__pv__Toggle: true,
            __relay_internal__pv__Added: 42,
          },
          argumentNames: ['count', 'cursor'],
        },
        'posts.unchanged': {
          friendlyName: 'StaticQuery',
          docId: '200',
          argumentNames: ['id'],
        },
        'unmapped.BrandNewMutation': {
          friendlyName: 'BrandNewMutation',
          docId: '999',
        },
      },
    };

    const report = diffManifests(base, candidate);
    expect(report.changedDocIds).toEqual([
      { key: 'posts.feed', friendlyName: 'FeedQuery', before: '100', after: '101' },
    ]);
    expect(report.changedFlags).toEqual([
      {
        key: 'posts.feed',
        changes: [
          { flag: '__relay_internal__pv__Added', before: undefined, after: 42 },
          { flag: '__relay_internal__pv__Removed', before: 'old', after: undefined },
          { flag: '__relay_internal__pv__Toggle', before: false, after: true },
        ],
      },
    ]);
    expect(report.changedArgs).toEqual([
      { key: 'posts.feed', added: ['cursor'], removed: ['legacyArg'] },
    ]);
    expect(report.unmappedOperations).toEqual(['unmapped.BrandNewMutation']);
    expect(report.unchangedCount).toBe(1);

    const textOut = formatDiffReport(report, false);
    expect(textOut).toContain('posts.feed');
    expect(textOut).toContain('100 -> 101');
    expect(textOut).toContain('unmapped.BrandNewMutation');

    const jsonOut = formatDiffReport(report, true);
    expect(JSON.parse(jsonOut)).toEqual(report);
  });

  it('resolves flagPresets when computing changedFlags and unchangedCount', () => {
    const presets = {
      'relay.core': {
        __relay_internal__pv__CoreFlag: true,
        __relay_internal__pv__Limit: 10,
      },
    };
    const base: Record<string, OperationSpec> = {
      'posts.withPreset': {
        friendlyName: 'WithPresetQuery',
        kind: 'query',
        docId: '100',
        flagPresets: ['relay.core'],
      },
    };
    const candidate: OverrideDocument = {
      schemaVersion: 1,
      updatedAt: '2026-12-06T14:00:00.000Z',
      operations: {
        'posts.withPreset': {
          friendlyName: 'WithPresetQuery',
          docId: '100',
          flagOverrides: {
            __relay_internal__pv__CoreFlag: true,
            __relay_internal__pv__Limit: 10,
          },
        },
      },
    };

    const report = diffManifests(base, candidate, presets);
    expect(report.changedFlags).toEqual([]);
    expect(report.unchangedCount).toBe(1);
  });
});

function createCaptureIo(): { readonly io: CliIo; stdout: () => string; stderr: () => string } {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  return {
    io: {
      stdout: (text: string) => {
        outChunks.push(text);
      },
      stderr: (text: string) => {
        errChunks.push(text);
      },
    },
    stdout: () => outChunks.join(''),
    stderr: () => errChunks.join(''),
  };
}

async function createValidRegistryDir(prefix: string): Promise<string> {
  const dir = await makeTempDir(prefix);
  await writeJsonAtomic(join(dir, 'presets', 'relay-flags.json'), {
    schemaVersion: 1,
    presets: { core: { __relay_internal__pv__EnableCompact: false } },
  });
  await writeJsonAtomic(join(dir, 'web', 'index.json'), {
    schemaVersion: 1,
    revision: 'rev-1',
    files: ['sample.json'],
  });
  await writeJsonAtomic(join(dir, 'web', 'sample.json'), {
    schemaVersion: 1,
    domain: 'sample',
    operations: {
      'sample.feed': {
        friendlyName: 'SampleFeedQuery',
        kind: 'query',
        docId: '111111',
        flagPresets: ['core'],
        argumentNames: ['count'],
      },
      'sample.profile': {
        friendlyName: 'SampleProfileQuery',
        kind: 'query',
        docId: '778899001122',
        flagOverrides: { __relay_internal__pv__EnableCompact: false },
        argumentNames: ['userId'],
      },
    },
  });
  return dir;
}

describe('metagraph CLI runner (harvest, diff, validate)', () => {
  it('prints usage for --help, -h, and help, and returns 1 on unknown command or invalid flags', async () => {
    for (const args of [['--help'], ['-h'], ['help']]) {
      const cap = createCaptureIo();
      const code = await runCli(args, cap.io);
      expect(code).toBe(0);
      expect(cap.stdout()).toContain('Usage:');
      expect(cap.stderr()).toBe('');
    }

    const badCases = [
      [],
      ['unknown-cmd'],
      ['harvest'],
      ['harvest', '--har', 'a.har', '--bundle', 'dir', '--out', 'out.json'],
      ['diff', '--base', 'dir'],
      ['validate'],
      ['validate', '--unknown-flag'],
      ['validate', '--json', 'some-dir'],
      ['diff', '--base', 'dir', '--candidate', 'cand.json', '--out', 'bad.json'],
      ['harvest', '--har', 'a.har', '--out', 'out.json', '--json'],
    ];
    for (const args of badCases) {
      const cap = createCaptureIo();
      const code = await runCli(args, cap.io);
      expect(code).toBe(1);
      expect(cap.stderr().trim().length).toBeGreaterThan(0);
    }

    const xorEmptyBundleCap = createCaptureIo();
    expect(await runCli(['harvest', '--har', 'a.har', '--bundle', '', '--out', 'out.json'], xorEmptyBundleCap.io)).toBe(1);
    expect(xorEmptyBundleCap.stderr()).toContain('exactly one of --har');

    const emptyBaseCap = createCaptureIo();
    expect(await runCli(['harvest', '--har', join(FIXTURES_DIR, 'sample.har'), '--base', '', '--out', 'out.json'], emptyBaseCap.io)).toBe(1);
    expect(emptyBaseCap.stderr()).toContain('--base');

    const emptyHarCap = createCaptureIo();
    expect(await runCli(['harvest', '--har', '', '--out', 'out.json'], emptyHarCap.io)).toBe(1);
    expect(emptyHarCap.stderr()).toContain('--har');
  });

  it('validates a valid registry directory (exit 0) and reports errors on invalid directory (exit 1)', async () => {
    const validDir = await createValidRegistryDir('metagraph-cli-valid-');
    const validCap = createCaptureIo();
    expect(await runCli(['validate', validDir], validCap.io)).toBe(0);
    expect(validCap.stdout()).toContain('2 operations');
    expect(validCap.stderr()).toBe('');

    const formatted = formatValidationReport(validDir, 2, [
      { severity: 'warning', path: 'operations.a', message: 'Duplicate friendlyName' },
    ]);
    expect(formatted).toContain('[WARNING]');

    const invalidDir = await makeTempDir('metagraph-cli-invalid-');
    await writeJsonAtomic(join(invalidDir, 'presets', 'relay-flags.json'), {
      schemaVersion: 1,
      presets: {},
    });
    await writeJsonAtomic(join(invalidDir, 'web', 'index.json'), {
      schemaVersion: 1,
      files: ['broken.json'],
    });
    await writeJsonAtomic(join(invalidDir, 'web', 'broken.json'), {
      schemaVersion: 1,
      operations: {
        'broken.op': { friendlyName: 'BrokenOp', kind: 'query', docId: 'not-numeric' },
      },
    });

    const invalidCap = createCaptureIo();
    expect(await runCli(['validate', invalidDir], invalidCap.io)).toBe(1);
    expect(invalidCap.stderr()).toContain('docId must contain digits only');
  });

  it('runs harvest --har and diff --json end-to-end cleanly', async () => {
    const workDir = await makeTempDir('metagraph-cli-work-');
    const validDir = await createValidRegistryDir('metagraph-cli-base-');
    const sampleHar = join(FIXTURES_DIR, 'sample.har');
    const outHarFile = join(workDir, 'harvested-har.json');

    const harCap = createCaptureIo();
    expect(await runCli(['harvest', '--har', sampleHar, '--out', outHarFile], harCap.io)).toBe(0);
    const writtenHar: unknown = JSON.parse(await readFile(outHarFile, 'utf8'));
    const validated = validateOverrideDocument(writtenHar);
    expect(Object.keys(validated.operations)).toHaveLength(2);
    expect(JSON.stringify(validated)).not.toContain('TOP_SECRET_COOKIE');

    const outBundleFile = join(workDir, 'harvested-bundle.json');
    const bundleDir = await makeTempDir('metagraph-cli-bsrc-');
    await writeFile(join(bundleDir, 'sample-bundle.js'), await readFile(join(FIXTURES_DIR, 'sample-bundle.js'), 'utf8'), 'utf8');
    const bundleCap = createCaptureIo();
    expect(
      await runCli(
        ['harvest', '--bundle', bundleDir, '--base', validDir, '--out', outBundleFile],
        bundleCap.io,
      ),
    ).toBe(0);
    const validatedBundle = validateOverrideDocument(JSON.parse(await readFile(outBundleFile, 'utf8')));
    expect(validatedBundle.operations['sample.feed']?.docId).toBe('9988776655443322');

    const diffCap = createCaptureIo();
    expect(
      await runCli(
        ['diff', '--base', validDir, '--candidate', outBundleFile, '--json'],
        diffCap.io,
      ),
    ).toBe(0);
    const diffJson: unknown = JSON.parse(diffCap.stdout());
    expect(diffJson).toMatchObject({
      changedDocIds: [
        { key: 'sample.feed', friendlyName: 'SampleFeedQuery', before: '111111', after: '9988776655443322' },
      ],
      unmappedOperations: ['unmapped.SampleCommentMutation'],
      unchangedCount: 0,
    });

    const presetCandFile = join(workDir, 'preset-cand.json');
    await writeJsonAtomic(presetCandFile, {
      schemaVersion: 1,
      updatedAt: '2026-12-06T14:00:00.000Z',
      operations: {
        'sample.feed': {
          friendlyName: 'SampleFeedQuery',
          docId: '111111',
          flagOverrides: { __relay_internal__pv__EnableCompact: false },
          argumentNames: ['count'],
        },
      },
    });
    const presetDiffCap = createCaptureIo();
    expect(
      await runCli(['diff', '--base', validDir, '--candidate', presetCandFile, '--json'], presetDiffCap.io),
    ).toBe(0);
    expect(JSON.parse(presetDiffCap.stdout())).toMatchObject({
      changedDocIds: [],
      changedFlags: [],
      changedArgs: [],
      unchangedCount: 1,
    });

    const missingCandidateCap = createCaptureIo();
    expect(
      await runCli(
        ['diff', '--base', validDir, '--candidate', join(workDir, 'missing.json')],
        missingCandidateCap.io,
      ),
    ).toBe(1);
    expect(missingCandidateCap.stderr()).toContain('not found');

    expect(harvestFromHar({ unexpected: true }).operations).toEqual({});
  });
});
