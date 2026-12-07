import { describe, expect, it } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_MOBILE_PROFILE, mergeMobileProfile } from '../../src/mobile/profile.js';
import {
  extractActionName,
  extractTwoFactorContext,
  parseScreenResponse,
} from '../../src/mobile/screen-parser.js';

function wrapScreenPayload(
  payload: Record<string, unknown>,
  keys = {
    root: DEFAULT_MOBILE_PROFILE.screenRootKey,
    action: DEFAULT_MOBILE_PROFILE.screenActionKey,
    body: DEFAULT_MOBILE_PROFILE.screenPayloadKey,
  },
): Record<string, unknown> {
  return {
    data: {
      [keys.root]: {
        root_action: {
          action: {
            action_bundle: {
              [keys.action]: JSON.stringify({
                layout: {
                  [keys.body]: payload,
                },
              }),
            },
          },
        },
      },
    },
  };
}

describe('mobile screen-parser', () => {
  it('parses screen bundle action, functions, states, embedded payloads, attribution, and escaped access token', () => {
    const actionString =
      '(bk.action.core.TakeLast, (bk.action.session.Save, "{\\"session_key\\":\\"sk1\\",\\"access_token\\":\\"TOK_ABC_999\\",\\"uid\\":42}"))';
    const response = wrapScreenPayload({
      action: actionString,
      ft: {
        fn1: '(bk.action.array.Make, "a")',
        fn2: 'plain-fallback-action',
      },
      data: [{ id: 's1', type: 'string', data: { key: 'login_state' } }],
      embedded_payloads: [
        { id: 'e1', payload: { layout: {} } },
        { id: 'e2', payload: {} },
      ],
      props: [{ id: 'p1', name: 'title' }],
      error_attribution: {
        logging_id: JSON.stringify({
          callsite: JSON.stringify({ module: 'auth_screen' }),
          push_phase: 'C3',
          version: '12',
          request_id: 'req-123',
          www_revision: 999001,
        }),
      },
    });

    const parsed = parseScreenResponse(response);
    expect(parsed.mainAction).toBe('core.TakeLast');
    expect(parsed.functions).toEqual([
      { key: 'fn1', name: 'array.Make' },
      { key: 'fn2', name: 'plain-fallback-action' },
    ]);
    expect(parsed.states).toEqual([{ id: 's1', type: 'string', key: 'login_state' }]);
    expect(parsed.embeddedPayloads).toEqual([
      { id: 'e1', hasLayout: true },
      { id: 'e2', hasLayout: false },
    ]);
    expect(parsed.props).toEqual([{ id: 'p1', name: 'title' }]);
    expect(parsed.accessToken).toBe('TOK_ABC_999');

    const firstKeyResp = wrapScreenPayload({
      action: '(bk.action.session.Save, "{\\"access_token\\":\\"TOK_FIRST_KEY\\"}")',
    });
    expect(parseScreenResponse(firstKeyResp).accessToken).toBe('TOK_FIRST_KEY');
    expect(parsed.errorAttribution).toEqual({
      callsite: { module: 'auth_screen' },
      pushPhase: 'C3',
      version: '12',
      requestId: 'req-123',
      wwwRevision: 999001,
    });
    expect(parsed.raw.ftCount).toBe(2);
    expect(parsed.raw.stateCount).toBe(1);
    expect(parsed.raw.embeddedCount).toBe(2);
    expect(parsed.raw.propsCount).toBe(1);
  });

  it('supports custom profile keys and falls back when error_attribution.logging_id is non-JSON', () => {
    const customProfile = mergeMobileProfile({
      screenRootKey: 'custom_root',
      screenActionKey: 'custom_bundle_action',
      screenPayloadKey: 'custom_payload',
    });
    const response = wrapScreenPayload(
      {
        action: '(bk.action.nav.Open, "home")',
        error_attribution: { logging_id: 'not-json' },
      },
      {
        root: 'custom_root',
        action: 'custom_bundle_action',
        body: 'custom_payload',
      },
    );

    const parsed = parseScreenResponse(response, customProfile);
    expect(parsed.mainAction).toBe('nav.Open');
    expect(parsed.accessToken).toBeNull();
    expect(parsed.errorAttribution).toEqual({ raw: { logging_id: 'not-json' } });
  });

  it('extracts two-factor screenName and verification context', () => {
    const twoFactorAction =
      '(bk.action.core.Call, 35, "com.example.two_step_verification.entry", (bk.action.map.Make, (bk.action.array.Make, "two_step_verification_context"), (bk.action.array.Make, "CTX_TOKEN_777")))';
    const response = wrapScreenPayload({ action: twoFactorAction });

    expect(extractTwoFactorContext(response)).toEqual({
      screenName: 'com.example.two_step_verification.entry',
      context: 'CTX_TOKEN_777',
    });

    const plainResponse = wrapScreenPayload({ action: '(bk.action.core.Noop)' });
    expect(extractTwoFactorContext(plainResponse)).toEqual({});
  });

  it('throws MetaGraphError(parse) for missing bundle or malformed JSON and truncates unknown action names', () => {
    expect(() => parseScreenResponse({})).toThrow(MetaGraphError);
    expect(() =>
      parseScreenResponse({
        data: {
          screen_action: {
            root_action: { action: { action_bundle: { screen_bundle_action: '{bad' } } },
          },
        },
      }),
    ).toThrow(MetaGraphError);
    expect(extractActionName('')).toBe('');
    expect(extractActionName('x'.repeat(80))).toHaveLength(50);
  });
});
