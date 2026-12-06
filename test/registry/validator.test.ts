import { describe, expect, it } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import {
  validateManifestDocument,
  validateOverrideDocument,
  validatePresetDocument,
  validateRegistryBundle,
} from '../../src/registry/validator.js';

function catchValidationError(fn: () => unknown): MetaGraphError {
  try {
    fn();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(MetaGraphError);
    if (error instanceof MetaGraphError) {
      expect(error.category).toBe('validation');
      return error;
    }
  }
  throw new Error('Expected MetaGraphError(validation) to be thrown');
}

describe('registry validator', () => {
  it('validates valid preset documents and rejects invalid schemaVersion, values, or forbidden keys', () => {
    const presets = validatePresetDocument({
      schemaVersion: 1,
      presets: {
        base_web: {
          __relay_internal__pv__useNewRenderer: true,
          __relay_internal__pv__maxItems: 25,
          __relay_internal__pv__variant: 'compact',
          __relay_internal__pv__nullableFlag: null,
        },
      },
    });

    expect(presets['base_web']?.['__relay_internal__pv__useNewRenderer']).toBe(true);
    expect(presets['base_web']?.['__relay_internal__pv__maxItems']).toBe(25);

    catchValidationError(() =>
      validatePresetDocument({ schemaVersion: 2, presets: {} }),
    );
    catchValidationError(() =>
      validatePresetDocument({ schemaVersion: 1, presets: { bad: { nested: { a: 1 } } } }),
    );
    catchValidationError(() =>
      validatePresetDocument({ schemaVersion: 1, presets: { bad: { inf: Number.NaN } } }),
    );

    const protoRaw = JSON.parse('{"schemaVersion":1,"presets":{"__proto__":{"flag":true}}}') as unknown;
    catchValidationError(() => validatePresetDocument(protoRaw));

    const protoFlagRaw = JSON.parse(
      '{"schemaVersion":1,"presets":{"ok":{"constructor":true}}}',
    ) as unknown;
    catchValidationError(() => validatePresetDocument(protoFlagRaw));
  });

  it('accepts valid manifests with docId OR clientDocId and validates optional fields', () => {
    const knownPresets = new Set(['core_flags']);
    const manifest = validateManifestDocument(
      {
        schemaVersion: 1,
        revision: '2026.12.06',
        domain: 'posts',
        operations: {
          'posts.list': {
            friendlyName: 'PostListQuery',
            kind: 'query',
            docId: '1234567890',
            fallbackDocIds: ['1234567891'],
            channel: 'web',
            transport: 'any',
            browserStrategy: 'xhr',
            flagPresets: ['core_flags'],
            flagOverrides: { __relay_internal__pv__enableSort: true },
            defaults: { count: 10 },
            responsePaths: ['data.node.feed'],
            argumentNames: ['count', 'cursor'],
            callerClass: 'RelayModern',
            analyticsTags: ['feed'],
            notes: 'Main feed query',
          },
          'posts.draft': {
            friendlyName: 'PostDraftMutation',
            kind: 'mutation',
            clientDocId: 'client-doc-42',
          },
        },
      },
      knownPresets,
    );

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.operations['posts.list']?.docId).toBe('1234567890');
    expect(manifest.operations['posts.draft']?.clientDocId).toBe('client-doc-42');
  });

  it('rejects manifests with invalid schemaVersion, missing IDs, invalid kind, unknown preset, or __proto__ keys', () => {
    const knownPresets = new Set(['known']);

    catchValidationError(() =>
      validateManifestDocument({ schemaVersion: 99, operations: {} }),
    );

    catchValidationError(() =>
      validateManifestDocument({
        schemaVersion: 1,
        operations: {
          'posts.bad': { friendlyName: 'BadOp', kind: 'query', docId: '' },
        },
      }),
    );

    catchValidationError(() =>
      validateManifestDocument({
        schemaVersion: 1,
        operations: {
          'posts.alpha': { friendlyName: 'BadDocId', kind: 'query', docId: 'abc123' },
        },
      }),
    );

    catchValidationError(() =>
      validateManifestDocument({
        schemaVersion: 1,
        operations: {
          'posts.sub': { friendlyName: 'SubOp', kind: 'subscription', docId: '123' },
        },
      }),
    );

    catchValidationError(() =>
      validateManifestDocument(
        {
          schemaVersion: 1,
          operations: {
            'posts.preset': {
              friendlyName: 'MissingPresetOp',
              kind: 'query',
              docId: '123',
              flagPresets: ['missing_preset'],
            },
          },
        },
        knownPresets,
      ),
    );

    const protoOp = JSON.parse(
      '{"schemaVersion":1,"operations":{"__proto__":{"friendlyName":"X","kind":"query","docId":"123"}}}',
    ) as unknown;
    catchValidationError(() => validateManifestDocument(protoOp));

    const protoDefault = JSON.parse(
      '{"schemaVersion":1,"operations":{"op.safe":{"friendlyName":"X","kind":"query","docId":"123","defaults":{"__proto__":{"polluted":true}}}}}',
    ) as unknown;
    catchValidationError(() => validateManifestDocument(protoDefault));
  });

  it('validates partial OverrideDocument patches and rejects invalid override payloads', () => {
    const override = validateOverrideDocument({
      schemaVersion: 1,
      updatedAt: '2026-12-06T12:00:00.000Z',
      revision: 'patch-1',
      presets: {
        base_web: { __relay_internal__pv__overrideFlag: false },
      },
      operations: {
        'posts.list': {
          docId: '99887766',
          flagOverrides: { __relay_internal__pv__extra: 'on' },
        },
      },
    });

    expect(override.operations['posts.list']?.docId).toBe('99887766');
    expect(override.presets?.['base_web']?.['__relay_internal__pv__overrideFlag']).toBe(false);

    catchValidationError(() =>
      validateOverrideDocument({
        schemaVersion: 2,
        updatedAt: '2026-12-06T12:00:00.000Z',
        operations: {},
      }),
    );

    catchValidationError(() =>
      validateOverrideDocument({
        schemaVersion: 1,
        updatedAt: '',
        operations: {},
      }),
    );

    catchValidationError(() =>
      validateOverrideDocument({
        schemaVersion: 1,
        updatedAt: '2026-12-06T12:00:00.000Z',
        operations: {
          'posts.list': { docId: 'not-digits' },
        },
      }),
    );
  });

  it('collects bundle errors and emits warning on duplicate friendlyName + channel with conflicting docIds', () => {
    const issues = validateRegistryBundle({
      presets: {
        core_flags: { __relay_internal__pv__a: true },
      },
      operations: {
        'posts.primary': {
          friendlyName: 'SharedFeedQuery',
          kind: 'query',
          docId: '111',
          flagPresets: ['core_flags'],
        },
        'posts.duplicate': {
          friendlyName: 'SharedFeedQuery',
          kind: 'query',
          docId: '222',
          channel: 'web',
        },
        'posts.business': {
          friendlyName: 'SharedFeedQuery',
          kind: 'query',
          docId: '333',
          channel: 'business',
        },
        'posts.broken': {
          friendlyName: '',
          kind: 'query',
          docId: 'bad',
          flagPresets: ['unknown_preset'],
        },
      },
    });

    const warnings = issues.filter((issue) => issue.severity === 'warning');
    const errors = issues.filter((issue) => issue.severity === 'error');

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.path).toBe('operations.posts.duplicate');
    expect(errors.length).toBeGreaterThanOrEqual(3);
  });
});
