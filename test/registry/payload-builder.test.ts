import { describe, expect, it } from 'vitest';
import { buildOperationVariables } from '../../src/registry/payload-builder.js';
import type { FlagPresetMap, ResolvedOperation } from '../../src/registry/types.js';

describe('payload-builder', () => {
  it('merges presets, flagOverrides, defaults, callerVars, and relay-prefixed liveProvidedVariables in exact precedence order', () => {
    const presets: FlagPresetMap = Object.freeze({
      preset_a: Object.freeze({
        __relay_internal__pv__flagA: 'from_a',
        __relay_internal__pv__flagB: 'from_a',
        __relay_internal__pv__flagC: 'from_a',
      }),
      preset_b: Object.freeze({
        __relay_internal__pv__flagB: 'from_b',
        __relay_internal__pv__flagC: 'from_b',
      }),
    });

    const spec: ResolvedOperation = Object.freeze({
      key: 'posts.list',
      source: 'bundled',
      friendlyName: 'PostListQuery',
      kind: 'query',
      docId: '1001',
      channel: 'web',
      transport: 'any',
      browserStrategy: 'xhr',
      flagPresets: ['preset_a', 'preset_b'],
      flagOverrides: Object.freeze({
        __relay_internal__pv__flagC: 'from_override',
        __relay_internal__pv__flagD: 'from_override',
        count: 5,
      }),
      defaults: Object.freeze({
        __relay_internal__pv__flagD: 'from_defaults',
        count: 10,
        cursor: null,
      }),
      liveProvidedVariables: Object.freeze({
        __relay_internal__pv__flagE: 'from_spec_live',
        count: 999,
      }),
    });

    const callerVars = Object.freeze({
      count: 25,
      __relay_internal__pv__flagE: 'from_caller',
      __relay_internal__pv__flagF: 'from_caller',
    });

    const fromSpecLive = buildOperationVariables(spec, presets, callerVars);
    expect(fromSpecLive).toEqual({
      __relay_internal__pv__flagA: 'from_a',
      __relay_internal__pv__flagB: 'from_b',
      __relay_internal__pv__flagC: 'from_override',
      __relay_internal__pv__flagD: 'from_defaults',
      __relay_internal__pv__flagE: 'from_spec_live',
      __relay_internal__pv__flagF: 'from_caller',
      count: 25,
      cursor: null,
    });

    const fromOptionLive = buildOperationVariables(spec, presets, callerVars, {
      liveProvidedVariables: {
        __relay_internal__pv__flagE: 'from_option_live',
        __relay_internal__pv__flagF: 'from_option_live',
        ignoredNonPrefix: 'nope',
      },
    });
    expect(fromOptionLive['__relay_internal__pv__flagE']).toBe('from_option_live');
    expect(fromOptionLive['__relay_internal__pv__flagF']).toBe('from_option_live');
    expect(fromOptionLive['ignoredNonPrefix']).toBeUndefined();
  });

  it('skips undefined values and forbidden keys without mutating inputs', () => {
    const spec: ResolvedOperation = {
      key: 'posts.create',
      source: 'bundled',
      friendlyName: 'PostCreateMutation',
      kind: 'mutation',
      docId: '2002',
      channel: 'web',
      transport: 'any',
      browserStrategy: 'xhr',
      defaults: { count: 10, keepMe: 'yes' },
    };

    const callerVars = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":"bad","keepMe":"updated"}',
    ) as Record<string, unknown>;
    callerVars['count'] = undefined;

    const result = buildOperationVariables(spec, {}, callerVars);
    expect(result['count']).toBe(10);
    expect(result['keepMe']).toBe('updated');
    expect(Object.hasOwn(result, 'constructor')).toBe(false);
    expect(Object.hasOwn(result, '__proto__')).toBe(false);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('strips unknown non-relay arguments only when stripUnknownArguments is true and argumentNames is non-empty', () => {
    const spec: ResolvedOperation = {
      key: 'posts.search',
      source: 'runtime',
      friendlyName: 'PostSearchQuery',
      kind: 'query',
      docId: '3003',
      channel: 'web',
      transport: 'any',
      browserStrategy: 'xhr',
      defaults: { obsoleteArg: 'drop', limit: 20 },
      argumentNames: ['limit', 'query'],
    };

    const stripped = buildOperationVariables(
      spec,
      {},
      {
        query: 'hello',
        extraUnknown: 123,
        __relay_internal__pv__enableRank: true,
        custom_pv_flag: true,
      },
      { stripUnknownArguments: true },
    );

    expect(stripped).toEqual({
      limit: 20,
      query: 'hello',
      __relay_internal__pv__enableRank: true,
    });

    const withCustomPrefix = buildOperationVariables(
      spec,
      {},
      { query: 'hello', extraUnknown: 123, custom_pv_flag: true },
      { stripUnknownArguments: true, relayFlagPrefix: 'custom_pv_' },
    );
    expect(withCustomPrefix).toEqual({
      limit: 20,
      query: 'hello',
      custom_pv_flag: true,
    });

    const emptyArgSpec: ResolvedOperation = { ...spec, argumentNames: [] };
    const unstripped = buildOperationVariables(
      emptyArgSpec,
      {},
      { extraUnknown: 123 },
      { stripUnknownArguments: true },
    );
    expect(unstripped['extraUnknown']).toBe(123);
  });
});
