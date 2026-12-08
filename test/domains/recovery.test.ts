import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_WIRE_PROFILE } from '../../src/core/protocol/wire-profile.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import type {
  CaptchaSolver,
  GraphRequest,
  MailInbox,
  PageDriver,
  PhoneVerifier,
  TransportAdapter,
} from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import type { HttpTransport } from '../../src/core/transport/http-transport.js';
import type { DomainContext } from '../../src/domains/_shared/context.js';
import { RecoveryApi } from '../../src/api/business-ops.api.js';
import {
  detectRecoveryFlow,
  extractStepToken,
  runIdentityRecoveryFlow,
  runVerificationFlow,
} from '../../src/domains/recovery/index.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import type { FlagPresetMap, OperationSpec } from '../../src/registry/types.js';
import { validateManifestDocument, validatePresetDocument, validateRegistryBundle } from '../../src/registry/validator.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const USER_COOKIE = DEFAULT_WIRE_PROFILE.cookies.userId;

async function createRecoveryContext(
  send: TransportAdapter['send'],
  drivers?: {
    readonly mailInbox?: MailInbox;
    readonly captchaSolver?: CaptchaSolver;
    readonly phoneVerifier?: PhoneVerifier;
    readonly page?: PageDriver;
    readonly http?: HttpTransport;
  },
): Promise<{ readonly ctx: DomainContext; readonly requests: GraphRequest[] }> {
  const presetsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
  );
  const presets: FlagPresetMap = validatePresetDocument(presetsRaw);
  const manifestRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/web/recovery.json'), 'utf8'),
  );
  const manifest = validateManifestDocument(manifestRaw, new Set(Object.keys(presets)));
  const operations: Record<string, OperationSpec> = { ...manifest.operations };
  const registry = await OperationRegistry.create({ bundled: { presets, operations } });
  const session = new SessionStore({
    cookies: `${USER_COOKIE}=10001; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`,
    fetcher: async () => ({ tokens: { csrfToken: 'CSRF_TOK', lsdToken: 'LSD_TOK' } }),
  });
  const requests: GraphRequest[] = [];
  const httpTransport: TransportAdapter = {
    name: 'http',
    send: vi.fn(async (req, ctx, signal) => {
      requests.push(req);
      return send(req, ctx, signal);
    }),
  };
  const executor = new GraphExecutor({ registry, session, httpTransport });
  return {
    ctx: {
      executor,
      session,
      profile: DEFAULT_WIRE_PROFILE,
      ...(drivers?.mailInbox !== undefined ? { mailInbox: drivers.mailInbox } : {}),
      ...(drivers?.captchaSolver !== undefined ? { captchaSolver: drivers.captchaSolver } : {}),
      ...(drivers?.phoneVerifier !== undefined ? { phoneVerifier: drivers.phoneVerifier } : {}),
      ...(drivers?.page !== undefined ? { page: drivers.page } : {}),
      ...(drivers?.http !== undefined ? { http: drivers.http } : {}),
    },
    requests,
  };
}

describe('domains/recovery/detector', () => {
  it('classifies lock, verification, scraping warning, and unknown flows with custom rules', () => {
    expect(detectRecoveryFlow('https://web.example.invalid/checkpoint/identity/').flow).toBe('account_lock');
    expect(detectRecoveryFlow('https://web.example.invalid/checkpoint/appeal/').flow).toBe('identity_verification');
    expect(detectRecoveryFlow('https://web.example.invalid/scraping_warning/').flow).toBe('scraping_warning');
    expect(detectRecoveryFlow('https://web.example.invalid/feed/').flow).toBe('unknown');

    const fromHtml = detectRecoveryFlow(
      'https://web.example.invalid/checkpoint/gate',
      '<html>"button_text":"Continue","token":"tok_step_abc"<div>UFACBotCaptchaState</div></html>',
    );
    expect(fromHtml).toEqual({
      flow: 'identity_verification',
      url: 'https://web.example.invalid/checkpoint/gate',
      stepToken: 'tok_step_abc',
    });

    const custom = detectRecoveryFlow('https://web.example.invalid/custom/lock-gate', undefined, [
      { flow: 'account_lock', urlPatterns: ['/custom/lock-gate'] },
    ]);
    expect(custom.flow).toBe('account_lock');
  });

  it('extracts step tokens with bounded linear regexes and handles oversized/empty HTML safely', () => {
    expect(extractStepToken('')).toBeUndefined();
    expect(extractStepToken('{"button_text":"Start","meta":1,"token":"tok_btn_1"}')).toBe('tok_btn_1');
    expect(extractStepToken('{"serialized_state":"state_xyz_2"}')).toBe('state_xyz_2');
    expect(extractStepToken('{"updated_token":"tok_upd_3"}')).toBe('tok_upd_3');

    const padding = 'x'.repeat(20_000);
    expect(extractStepToken(`{"button_text":"A"${padding}`)).toBeUndefined();
  });
});

describe('domains/recovery/identity-flow', () => {
  it('completes full email OTP + password change + unlock FSM via MailInbox', async () => {
    const mailInbox: MailInbox = {
      waitForMessage: vi.fn(async () => ({
        from: 'security@example.invalid',
        subject: 'Your verification code',
        body: 'Use code 482910 to verify your account.',
        receivedAt: Date.now(),
      })),
    };
    const { ctx, requests } = await createRecoveryContext(
      async (req) => {
        if (req.operationKey === 'recovery.navigateStep') {
          const input = req.variables['input'] as Record<string, unknown>;
          const step = input['step'];
          if (step === 'STEPPER_CONFIRMATION') {
            return { status: 200, body: { data: { recovery_navigate: { token: 't1', screen: 'START' } } } };
          }
          if (step === 'ANTI_SCRIPTING_STEP') {
            return { status: 200, body: { data: { recovery_navigate: { token: 't2', challenge: 'EMAIL_CAPTCHA' } } } };
          }
          if (step === 'EMAIL_CAPTCHA') {
            return {
              status: 200,
              body: { data: { recovery_navigate: { token: 't3', contact_point: 'u***@example.com' } } },
            };
          }
          if (step === 'CONTACT_POINT_REVIEW') {
            return { status: 200, body: { data: { recovery_navigate: { token: 't7' } } } };
          }
          if (step === 'CHANGE_PASSWORD') {
            return {
              status: 200,
              body: { data: { recovery_navigate: { token: 't8', screen: 'EpsilonChangePasswordScreen' } } },
            };
          }
          return {
            status: 200,
            body: { data: { recovery_navigate: { token: 't10', title: 'Account Unlocked' } } },
          };
        }
        if (req.operationKey === 'recovery.triggerIdentityChallenge') {
          return { status: 200, body: { data: { challenge_trigger: { serialized_state: 's4' } } } };
        }
        if (req.operationKey === 'recovery.selectContactPoint') {
          return { status: 200, body: { data: { contact_point_select: { serialized_state: 's5' } } } };
        }
        if (req.operationKey === 'recovery.submitContactCode') {
          return { status: 200, body: { data: { contact_point_confirm: { updated_token: 't6' } } } };
        }
        if (req.operationKey === 'recovery.submitAuthenticityStep') {
          return { status: 200, body: { data: { authenticity_submit: { token: 't6b' } } } };
        }
        return { status: 200, body: { data: { password_change: { token: 't9' } } } };
      },
      { mailInbox },
    );

    const res = await runIdentityRecoveryFlow(ctx, {
      html: '<html>"button_text":"Get Started","token":"t0"</html>',
      newPassword: 'NewStrongPass!99',
    });

    expect(res.status).toBe('unlocked');
    expect(res.title).toBe('Account Unlocked');
    expect(res.passwordChanged).toBe('NewStrongPass!99');
    expect(mailInbox.waitForMessage).toHaveBeenCalledTimes(1);
    expect(requests.some((r) => r.operationKey === 'recovery.submitContactCode')).toBe(true);
    expect(requests.some((r) => r.operationKey === 'recovery.changePassword')).toBe(true);
  });

  it('returns typed awaiting_* halt states cleanly when challenge drivers or inputs are absent', async () => {
    const captchaCtx = await createRecoveryContext(async (req) => {
      const step = (req.variables['input'] as Record<string, unknown>)['step'];
      if (step === 'STEPPER_CONFIRMATION') {
        return { status: 200, body: { data: { recovery_navigate: { token: 't1' } } } };
      }
      return {
        status: 200,
        body: { data: { recovery_navigate: { token: 't2', captcha_persisted_data: 'cap_blob' } } },
      };
    });
    const capWait = await runIdentityRecoveryFlow(captchaCtx.ctx, { initialToken: 't0' });
    expect(capWait.status).toBe('awaiting_captcha');

    const bdayCtx = await createRecoveryContext(async (req) => {
      const step = (req.variables['input'] as Record<string, unknown>)['step'];
      if (step === 'STEPPER_CONFIRMATION') {
        return { status: 200, body: { data: { recovery_navigate: { token: 't1' } } } };
      }
      return {
        status: 200,
        body: { data: { recovery_navigate: { token: 't2', challenge: 'BIRTHDAY_CAPTCHA' } } },
      };
    });
    const bdayWait = await runIdentityRecoveryFlow(bdayCtx.ctx, { initialToken: 't0' });
    expect(bdayWait.status).toBe('awaiting_birthday');

    const smsCtx = await createRecoveryContext(async (req) => {
      const step = (req.variables['input'] as Record<string, unknown>)['step'];
      if (step === 'STEPPER_CONFIRMATION') {
        return { status: 200, body: { data: { recovery_navigate: { token: 't1' } } } };
      }
      return {
        status: 200,
        body: { data: { recovery_navigate: { token: 't2', challenge: 'TEXT_MESSAGE_CAPTCHA' } } },
      };
    });
    const smsWait = await runIdentityRecoveryFlow(smsCtx.ctx, { initialToken: 't0' });
    expect(smsWait.status).toBe('awaiting_sms');
  });

  it('solves captcha via CaptchaSolver and normalizes birthday leading zeros', async () => {
    const captchaSolver: CaptchaSolver = {
      solve: vi.fn(async () => 'CAP123'),
    };
    const capSetup = await createRecoveryContext(
      async (req) => {
        if (req.operationKey === 'recovery.submitCaptchaChallenge') {
          return { status: 200, body: { data: { captcha_submit: { token: 't_after_cap' } } } };
        }
        const input = req.variables['input'] as Record<string, unknown>;
        if (input['step'] === 'STEPPER_CONFIRMATION') {
          return { status: 200, body: { data: { recovery_navigate: { token: 't1' } } } };
        }
        if (input['step'] === 'ANTI_SCRIPTING_STEP') {
          return {
            status: 200,
            body: { data: { recovery_navigate: { token: 't2', captcha_persisted_data: 'cap_persisted' } } },
          };
        }
        return { status: 200, body: { data: { recovery_navigate: { token: 't_end', title: 'Done' } } } };
      },
      { captchaSolver },
    );
    const capRes = await runIdentityRecoveryFlow(capSetup.ctx, { initialToken: 't0' });
    expect(capRes.status).toBe('unlocked');
    expect(captchaSolver.solve).toHaveBeenCalledTimes(1);
    expect(capSetup.requests.some((r) => r.operationKey === 'recovery.submitCaptchaChallenge')).toBe(true);

    const bdaySetup = await createRecoveryContext(async (req) => {
      if (req.operationKey === 'recovery.submitBirthdayChallenge') {
        return { status: 200, body: { data: { birthday_submit: { token: 't_after_bday' } } } };
      }
      const input = req.variables['input'] as Record<string, unknown>;
      if (input['step'] === 'STEPPER_CONFIRMATION') {
        return { status: 200, body: { data: { recovery_navigate: { token: 't1' } } } };
      }
      if (input['step'] === 'ANTI_SCRIPTING_STEP') {
        return {
          status: 200,
          body: { data: { recovery_navigate: { token: 't2', challenge: 'BIRTHDAY_CAPTCHA' } } },
        };
      }
      return { status: 200, body: { data: { recovery_navigate: { token: 't_end', title: 'Done' } } } };
    });
    const bdayRes = await runIdentityRecoveryFlow(bdaySetup.ctx, {
      initialToken: 't0',
      birthday: { day: '05', month: '09', year: '1996' },
    });
    expect(bdayRes.status).toBe('unlocked');
    const bdayReq = bdaySetup.requests.find((r) => r.operationKey === 'recovery.submitBirthdayChallenge');
    const bdayInput = bdayReq?.variables['input'] as Record<string, unknown>;
    expect(bdayInput['day']).toBe('5');
    expect(bdayInput['month']).toBe('9');
    expect(bdayInput['year']).toBe('1996');
  });

  it('rejects untrusted recoveryUrl origins/schemes and out-of-range birthday values', async () => {
    const gotoMock = vi.fn(async () => undefined);
    const fetchPageMock = vi.fn(async () => ({
      status: 200,
      html: '<html>"token":"trusted_tok"</html>',
      setCookies: [],
      finalUrl: 'https://web.example.invalid/checkpoint/',
    }));
    const page: PageDriver = {
      goto: gotoMock,
      evaluate: vi.fn(async () => '<html>"token":"trusted_tok"</html>') as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
      setCookies: vi.fn(async () => undefined),
      url: vi.fn(() => 'https://web.example.invalid/checkpoint/'),
    };
    const http = { fetchPage: fetchPageMock } as unknown as HttpTransport;
    const { ctx } = await createRecoveryContext(async () => ({ status: 200, body: {} }), { page, http });

    await expect(runIdentityRecoveryFlow(ctx, { recoveryUrl: 'javascript:alert(1)' })).rejects.toMatchObject({
      category: 'validation',
    });
    await expect(
      runIdentityRecoveryFlow(ctx, { recoveryUrl: 'https://evil.example.test/checkpoint' }),
    ).rejects.toMatchObject({ category: 'validation' });
    expect(gotoMock).not.toHaveBeenCalled();

    const httpOnly = await createRecoveryContext(
      async (req) => {
        if (req.operationKey === 'recovery.navigateStep') {
          const step = (req.variables['input'] as Record<string, unknown>)['step'];
          if (step === 'STEPPER_CONFIRMATION') {
            return { status: 200, body: { data: { recovery_navigate: { token: 't1' } } } };
          }
          if (step === 'ANTI_SCRIPTING_STEP') {
            return { status: 200, body: { data: { recovery_navigate: { token: 't2', challenge: 'BIRTHDAY_CAPTCHA' } } } };
          }
        }
        return { status: 200, body: { data: { recovery_navigate: { token: 't3' } } } };
      },
      { http },
    );
    await expect(
      runIdentityRecoveryFlow(httpOnly.ctx, { recoveryUrl: 'https://evil.example.test/steal' }),
    ).rejects.toMatchObject({ category: 'validation' });
    expect(fetchPageMock).not.toHaveBeenCalled();

    for (const badBirthday of [
      { day: 0, month: 5, year: 1996 },
      { day: 35, month: 5, year: 1996 },
      { day: 5, month: '00', year: 1996 },
      { day: 5, month: 5, year: '' },
      { day: 5, month: 5, year: '99' },
    ]) {
      await expect(
        runIdentityRecoveryFlow(httpOnly.ctx, {
          recoveryUrl: 'https://web.example.invalid/checkpoint/',
          birthday: badBirthday,
        }),
      ).rejects.toMatchObject({ category: 'validation' });
    }
    expect(fetchPageMock).toHaveBeenCalledTimes(5);
  });
});

describe('domains/recovery/verification-flow', () => {
  it('completes captcha -> phone -> code -> image upload -> awaiting_review and releases phone allocation', async () => {
    const captchaSolver: CaptchaSolver = {
      solve: vi.fn(async () => 'captcha-token-1'),
    };
    const phoneVerifier: PhoneVerifier = {
      requestNumber: vi.fn(async () => ({ requestId: 'alloc-1', phoneNumber: '+15550199', countryCode: 'US' })),
      waitForCode: vi.fn(async () => '739104'),
      release: vi.fn(async () => undefined),
    };
    const uploadCheckpointPhoto = vi.fn(async () => 'receipt-handle-88');

    const { ctx, requests } = await createRecoveryContext(
      async (req) => {
        const input = req.variables['input'] as Record<string, unknown>;
        const action = input['action'];
        if (action === 'PROCEED') {
          return {
            status: 200,
            body: { data: { verification_action: { state: 'UFACBotCaptchaState RECAPTCHA', captcha_persist_data: 'cp_1' } } },
          };
        }
        if (action === 'SUBMIT_BOT_CAPTCHA_RESPONSE') {
          return {
            status: 200,
            body: { data: { verification_action: { state: 'UFACContactPointChallengeSetContactPointState' } } },
          };
        }
        if (action === 'SET_CONTACT_POINT') {
          return {
            status: 200,
            body: { data: { verification_action: { state: 'UFACContactPointChallengeSubmitCodeState' } } },
          };
        }
        if (action === 'SUBMIT_CODE') {
          return {
            status: 200,
            body: { data: { verification_action: { state: 'UFACImageUploadChallengeState UFACFilePickerImageUpload' } } },
          };
        }
        return {
          status: 200,
          body: { data: { verification_action: { state: 'UFACAwaitingReviewState' } } },
        };
      },
      { captchaSolver, phoneVerifier },
    );

    const res = await runVerificationFlow(ctx, {
      imagePath: '/tmp/portrait.jpg',
      uploadCheckpointPhoto,
    });

    expect(res.status).toBe('awaiting_review');
    expect(res.phoneNumber).toBe('+15550199');
    expect(res.uploadHandle).toBe('receipt-handle-88');
    expect(captchaSolver.solve).toHaveBeenCalledTimes(1);
    expect(phoneVerifier.requestNumber).toHaveBeenCalledTimes(1);
    expect(phoneVerifier.waitForCode).toHaveBeenCalledTimes(1);
    expect(phoneVerifier.release).toHaveBeenCalledWith('alloc-1');
    expect(uploadCheckpointPhoto).toHaveBeenCalledTimes(1);
    expect(requests.map((r) => (r.variables['input'] as Record<string, unknown>)['action'])).toEqual([
      'PROCEED',
      'SUBMIT_BOT_CAPTCHA_RESPONSE',
      'SET_CONTACT_POINT',
      'SUBMIT_CODE',
      'UPLOAD_IMAGE',
    ]);
  });

  it('stops cleanly with requires_manual_selfie on video/selfie screens and validates recovery manifest', async () => {
    const selfieCtx = await createRecoveryContext(async () => ({
      status: 200,
      body: { data: { verification_action: { state: 'UFACIVSSelfieVideoUploadScreenState' } } },
    }));
    const selfieRes = await runVerificationFlow(selfieCtx.ctx, {});
    expect(selfieRes.status).toBe('requires_manual_selfie');

    const api = new RecoveryApi(selfieCtx.ctx);
    expect(typeof api.detectFlow).toBe('function');
    expect(typeof api.extractStepToken).toBe('function');
    expect(typeof api.startAccountUnlock).toBe('function');
    expect(typeof api.startIdentityVerification).toBe('function');

    const presetsRaw: unknown = JSON.parse(
      await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
    );
    const manifestRaw: unknown = JSON.parse(
      await readFile(join(PACKAGE_ROOT, 'registry/web/recovery.json'), 'utf8'),
    );
    const presets = validatePresetDocument(presetsRaw);
    const manifest = validateManifestDocument(manifestRaw, new Set(Object.keys(presets)));
    expect(validateRegistryBundle({ presets, operations: manifest.operations })).toEqual([]);
  });

  it('releases phone allocation even when downstream verification dispatch throws', async () => {
    const phoneVerifier: PhoneVerifier = {
      requestNumber: vi.fn(async () => ({ requestId: 'alloc-err', phoneNumber: '+15550111' })),
      waitForCode: vi.fn(async () => '999111'),
      release: vi.fn(async () => undefined),
    };
    const { ctx } = await createRecoveryContext(
      async (req) => {
        const action = (req.variables['input'] as Record<string, unknown>)['action'];
        if (action === 'PROCEED') {
          return {
            status: 200,
            body: { data: { verification_action: { state: 'UFACContactPointChallengeSetContactPointState' } } },
          };
        }
        if (action === 'SET_CONTACT_POINT') {
          return {
            status: 200,
            body: { data: { verification_action: { state: 'UFACContactPointChallengeSubmitCodeState' } } },
          };
        }
        return { status: 500, body: { error: 'boom' } };
      },
      { phoneVerifier },
    );

    await expect(runVerificationFlow(ctx, {})).rejects.toThrow();
    expect(phoneVerifier.release).toHaveBeenCalledWith('alloc-err');
  });

  it('releases prior phone allocation before requesting a second number and halts standalone UFACIVSImageUploadScreenState', async () => {
    let allocSeq = 0;
    let setPhoneCount = 0;
    const phoneVerifier: PhoneVerifier = {
      requestNumber: vi.fn(async () => {
        allocSeq += 1;
        return { requestId: `alloc-${allocSeq}`, phoneNumber: `+1555010${allocSeq}` };
      }),
      waitForCode: vi.fn(async () => '123456'),
      release: vi.fn(async () => undefined),
    };
    const { ctx } = await createRecoveryContext(
      async (req) => {
        const action = (req.variables['input'] as Record<string, unknown>)['action'];
        if (action === 'PROCEED') {
          return {
            status: 200,
            body: { data: { verification_action: { state: 'UFACContactPointChallengeSetContactPointState' } } },
          };
        }
        if (action === 'SET_CONTACT_POINT') {
          setPhoneCount += 1;
          return {
            status: 200,
            body: {
              data: {
                verification_action: {
                  state: setPhoneCount === 1
                    ? 'UFACContactPointChallengeSetContactPointState'
                    : 'UFACIVSImageUploadScreenState',
                },
              },
            },
          };
        }
        return { status: 200, body: { data: { verification_action: { state: 'UFACAwaitingReviewState' } } } };
      },
      { phoneVerifier },
    );

    const res = await runVerificationFlow(ctx, {});
    expect(res.status).toBe('requires_manual_selfie');
    expect(res.reason).toBe('id_document_manual_upload_required');
    expect(phoneVerifier.release).toHaveBeenNthCalledWith(1, 'alloc-1');
    expect(phoneVerifier.release).toHaveBeenNthCalledWith(2, 'alloc-2');
    expect(phoneVerifier.release).toHaveBeenCalledTimes(2);
  });
});
