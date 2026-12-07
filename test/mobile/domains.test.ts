import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import axios, { type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, describe, expect, it } from 'vitest';
import { loadRegistryDirectory } from '../../src/registry/manifest-loader.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import { validateRegistryBundle } from '../../src/registry/validator.js';
import {
  cleanupVerifiedMedia,
  createMobileClient,
  DEFAULT_MOBILE_PROFILE,
  type MobileFileIdentity,
} from '../../src/mobile/index.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metagraph-mobile-domains-'));
  tempDirs.push(dir);
  return dir;
}

function makeResponse(config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosResponse {
  return { data, status, statusText: String(status), headers: {}, config };
}

function wrapScreen(action: string): Record<string, unknown> {
  return {
    data: {
      [DEFAULT_MOBILE_PROFILE.screenRootKey]: {
        root_action: {
          action: {
            action_bundle: {
              [DEFAULT_MOBILE_PROFILE.screenActionKey]: JSON.stringify({
                layout: {
                  [DEFAULT_MOBILE_PROFILE.screenPayloadKey]: { action },
                },
              }),
            },
          },
        },
      },
    },
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe('mobile registry and domain modules', () => {
  it('preserves mobile.feedCreateItem and validates all 8 canonical neutral mobile operations', async () => {
    const bundle = await loadRegistryDirectory(join(PACKAGE_ROOT, 'registry'));
    const issues = validateRegistryBundle(bundle);
    expect(issues).toEqual([]);

    const registry = await OperationRegistry.create();
    expect(registry.resolve('mobile.feedCreateItem').clientDocId).toBe('2000000000000001');
    const keys = [
      'mobile.loginScreen',
      'mobile.verifyTwoFactor',
      'mobile.createPost',
      'mobile.sendFriendRequest',
      'mobile.getCurrentUser',
      'mobile.getSessionCookies',
      'mobile.switchProfile',
      'mobile.getRankerSprouts',
    ];
    for (const key of keys) {
      const op = registry.resolve(key);
      expect(op.channel).toBe('mobile');
      expect(op.friendlyName.startsWith('Mobile')).toBe(true);
    }
  });

  it('completes loginScreenFlow with local TOTP 2FA and session cookie retrieval', async () => {
    const calls: string[] = [];
    const adapter: AxiosAdapter = async (config) => {
      const url = config.url ?? '';
      const bodyStr = typeof config.data === 'string' ? config.data : '';
      calls.push(url);
      if (url.endsWith('/pwd_key_fetch')) {
        return makeResponse(config, 200, { public_key: PUBLIC_PEM, key_id: 7 });
      }
      if (bodyStr.includes('2000000000001001')) {
        return makeResponse(
          config,
          200,
          wrapScreen(
            '(bk.action.core.Call, 35, "com.example.two_step_verification.entry", (bk.action.array.Make, "two_step_verification_context"), (bk.action.array.Make, "CTX_99"))',
          ),
        );
      }
      if (bodyStr.includes('2000000000001002')) {
        expect(bodyStr).toContain('CTX_99');
        return makeResponse(
          config,
          200,
          wrapScreen('(bk.action.session.Save, "{\\"access_token\\":\\"TOK_SCREEN_1\\"}")'),
        );
      }
      return makeResponse(config, 200, {
        data: {
          native_templates_async: {
            native_template_bundles: [
              {
                nt_bundle_attributes: [
                  {
                    profile_switcher_eligible_profile: {
                      session_info: {
                        access_token: 'TOK_SCREEN_FINAL',
                        session_cookies: 'session_uid=1001; session_secret=xyz',
                      },
                    },
                  },
                ],
              },
            ],
          },
        },
      });
    };

    const registry = await OperationRegistry.create();
    const mobile = createMobileClient({ axiosInstance: axios.create({ adapter }), registry, retryDelayMs: 0 });
    const result = await mobile.auth.loginScreenFlow({
      uid: '1001',
      password: 'demo-password',
      twoFactorSecret: TOTP_SECRET,
    });
    expect(result).toEqual({
      success: true,
      accessToken: 'TOK_SCREEN_FINAL',
      sessionCookies: 'session_uid=1001; session_secret=xyz',
    });
    expect(calls).toHaveLength(4);
  });

  it('completes loginRestFlow across HTTP 406 MFA challenge using local TOTP without tripping stop latch', async () => {
    const bodies: URLSearchParams[] = [];
    const adapter: AxiosAdapter = async (config) => {
      const url = config.url ?? '';
      if (url.endsWith('/pwd_key_fetch')) {
        return makeResponse(config, 200, { public_key: PUBLIC_PEM, key_id: 12 });
      }
      const params = new URLSearchParams(String(config.data ?? ''));
      bodies.push(params);
      if (params.get('credentials_type') === 'password') {
        expect(params.get('password')?.startsWith('#PWD_APP:2:')).toBe(true);
        return makeResponse(config, 406, {
          error: {
            code: 406,
            message: 'two-factor challenge',
            error_data: { login_first_factor: 'FIRST_FACTOR_TOK', uid: 555001 },
          },
        });
      }
      expect(params.get('credentials_type')).toBe('two_factor');
      expect(params.get('first_factor')).toBe('FIRST_FACTOR_TOK');
      expect(params.get('userid')).toBe('555001');
      expect(params.get('twofactor_code')).toMatch(/^\d{6}$/);
      return makeResponse(config, 200, {
        access_token: 'TOK_REST_2FA',
        session_cookies: [
          { name: 'session_uid', value: '555001' },
          { name: 'session_secret', value: 'sec_abc' },
        ],
      });
    };

    const mobile = createMobileClient({ axiosInstance: axios.create({ adapter }), retryDelayMs: 0 });
    const result = await mobile.auth.loginRestFlow({
      uid: '555001',
      password: 'my-password',
      twoFactorSecret: TOTP_SECRET,
    });
    expect(result).toEqual({
      success: true,
      accessToken: 'TOK_REST_2FA',
      sessionCookies: 'session_uid=555001; session_secret=sec_abc',
    });
    expect(mobile.getStopState()).toEqual({ stopped: false, reason: null });
    expect(bodies).toHaveLength(2);
  });

  it('handles getCurrentUser, switchProfile, and sendFriendRequest OUTGOING_REQUEST validation without retry', async () => {
    let callCount = 0;
    const adapter: AxiosAdapter = async (config) => {
      callCount += 1;
      const body = String(config.data ?? '');
      if (body.includes('2000000000001005')) {
        return makeResponse(config, 200, { data: { viewer: { actor: { id: '1001', name: 'Alex' } } } });
      }
      if (body.includes('2000000000001007')) {
        return makeResponse(config, 200, { data: { switched: true } });
      }
      if (body.includes('2002')) {
        return makeResponse(config, 200, {
          data: { friend_request_send: { friend_requestees: [{ id: '2002', friendship_status: 'OUTGOING_REQUEST' }] } },
        });
      }
      if (body.includes('3003')) {
        return makeResponse(config, 200, {
          data: { friend_request_send: { friend_requestees: [{ id: '3003', friendship_status: 'CAN_REQUEST' }] } },
        });
      }
      return makeResponse(config, 503, 'unavailable');
    };

    const mobile = createMobileClient({ axiosInstance: axios.create({ adapter }), retryDelayMs: 0 });
    const user = await mobile.account.getCurrentUser();
    expect(user).toMatchObject({ id: '1001', name: 'Alex' });

    const switched = await mobile.auth.switchProfile('9009');
    expect(switched).toEqual({ data: { switched: true } });

    expect((await mobile.friends.sendFriendRequest('1001', '1001')).success).toBe(false);
    expect((await mobile.friends.sendFriendRequest('bad', '2002')).success).toBe(false);
    expect((await mobile.friends.sendFriendRequest('1001', '2002')).success).toBe(true);
    expect((await mobile.friends.sendFriendRequest('1001', '3003')).success).toBe(false);

    const before503 = callCount;
    const errRes = await mobile.friends.sendFriendRequest('1001', '4004');
    expect(errRes.success).toBe(false);
    expect(callCount - before503).toBe(1);
  });

  it('uploads photos with safe file guard, completes 4-step video upload, and rejects symlinks when supported', async () => {
    const dir = await makeTempDir();
    const imgPath = join(dir, 'sample.jpg');
    const vidPath = join(dir, 'clip.mp4');
    await writeFile(imgPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    await writeFile(vidPath, Buffer.from('0123456789abcdef', 'utf8'));

    const seenUrls: string[] = [];
    const adapter: AxiosAdapter = async (config) => {
      const url = config.url ?? '';
      seenUrls.push(`${(config.method ?? 'get').toUpperCase()} ${url}`);
      if (url.endsWith('/me/photos')) {
        return makeResponse(config, 200, { id: 'photo_77' });
      }
      if (url.includes('/v2.3/1001/videos') && seenUrls.filter((u) => u.includes('/videos')).length === 1) {
        return makeResponse(config, 200, {
          video_id: 'vid_88',
          upload_session_id: 'sess_1',
          start_offset: '0',
          end_offset: '16',
        });
      }
      if ((config.method ?? '').toLowerCase() === 'get' && url.includes('/media_video/')) {
        return makeResponse(config, 200, { dc: 'dc1', offset: 0 });
      }
      if ((config.method ?? '').toLowerCase() === 'post' && url.includes('/media_video/')) {
        return makeResponse(config, 200, { h: 'handle_xyz' });
      }
      return makeResponse(config, 200, { start_offset: '16', end_offset: '16' });
    };

    const mobile = createMobileClient({ axiosInstance: axios.create({ adapter }), retryDelayMs: 0 });
    const photo = await mobile.upload.uploadPhoto({ filePath: imgPath });
    expect(photo.success).toBe(true);
    expect(photo.photoId).toBe('photo_77');
    expect(photo.identity?.size).toBe(4);

    const videoBatch = await mobile.upload.uploadPhotoBatch([vidPath]);
    expect(videoBatch.success).toBe(false);
    expect(videoBatch.unsupported).toBe('video');

    const video = await mobile.upload.uploadVideoComplete('1001', vidPath);
    expect(video.success).toBe(true);
    expect(video.videoId).toBe('vid_88');
    expect(seenUrls.some((entry) => entry.startsWith('GET https://mobile-upload.example.invalid/media_video/'))).toBe(true);

    const linkPath = join(dir, 'link.jpg');
    let symlinkCreated = false;
    try {
      await symlink(imgPath, linkPath);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      const linkRes = await mobile.upload.uploadPhoto({ filePath: linkPath });
      expect(linkRes.success).toBe(false);
    }
  });

  it('publishes personal post with no retry and runs verified safe media cleanup', async () => {
    const dir = await makeTempDir();
    const deletePath = join(dir, 'remove-me.jpg');
    const keepPendingPath = join(dir, 'keep-pending.jpg');
    const tamperedPath = join(dir, 'tampered.jpg');
    await writeFile(deletePath, Buffer.from([0xff, 0xd8, 0x01, 0xd9]));
    await writeFile(keepPendingPath, Buffer.from([0xff, 0xd8, 0x02, 0xd9]));
    await writeFile(tamperedPath, Buffer.from([0xff, 0xd8, 0x03, 0xd9]));

    let photoCounter = 0;
    let postAttempts = 0;
    const adapter: AxiosAdapter = async (config) => {
      const url = config.url ?? '';
      const body = String(config.data ?? '');
      if (url.endsWith('/me/photos')) {
        photoCounter += 1;
        return makeResponse(config, 200, { id: `p_${photoCounter}` });
      }
      if (body.includes('2000000000001008')) {
        return makeResponse(config, 200, { data: { sprouts_surfaces: { ranker_request_id: 'rank_42' } } });
      }
      postAttempts += 1;
      if (body.includes('trigger-503')) {
        return makeResponse(config, 503, 'server error');
      }
      return makeResponse(config, 200, { data: { story_create: { story: { id: 'story_500' } } } });
    };

    const mobile = createMobileClient({ axiosInstance: axios.create({ adapter }), retryDelayMs: 0 });
    const confirmed = await mobile.posts.createPersonalPost({
      actorId: '1001',
      message: 'Hello world',
      privacy: 'FRIENDS',
      mediaPaths: [deletePath, keepPendingPath],
      pendingMediaPaths: [keepPendingPath],
      removeMediaAfterSuccess: true,
    });
    expect(confirmed.state).toBe('confirmed');
    if (confirmed.state === 'confirmed') {
      expect(confirmed.storyId).toBe('story_500');
      expect(confirmed.cleanup?.removed).toHaveLength(1);
      expect(confirmed.cleanup?.skipped).toHaveLength(1);
    }
    expect(existsSync(deletePath)).toBe(false);
    expect(existsSync(keepPendingPath)).toBe(true);

    // Tampered file must be skipped by cleanupVerifiedMedia
    const fakeIdentity: MobileFileIdentity = {
      path: tamperedPath,
      dev: 0,
      ino: 0,
      size: 4,
      mtimeMs: 0,
      ctimeMs: 0,
      sha256: '0000000000000000000000000000000000000000000000000000000000000000',
    };
    const cleanup = await cleanupVerifiedMedia([fakeIdentity]);
    expect(cleanup.removed).toEqual([]);
    expect(cleanup.skipped).toHaveLength(1);
    expect((await readFile(tamperedPath)).byteLength).toBe(4);

    // Non-retry guarantee on createPersonalPost
    postAttempts = 0;
    const failed = await mobile.posts.createPersonalPost({
      actorId: '1001',
      message: 'trigger-503',
      rankerRequestId: 'rank_42',
    });
    expect(failed).toEqual({ state: 'unknown', reason: 'transport' });
    expect(postAttempts).toBe(1);
  });

  it('fails closed on missing 2FA secret, dual error+token REST frame, and preserves media on rejected post', async () => {
    const dir = await makeTempDir();
    const keepImg = join(dir, 'keep.jpg');
    await writeFile(keepImg, Buffer.from([0xff, 0xd8, 0x05, 0xd9]));

    const missingSecretAdapter: AxiosAdapter = async (config) => {
      if ((config.url ?? '').endsWith('/pwd_key_fetch')) {
        return makeResponse(config, 200, { public_key: PUBLIC_PEM, key_id: 1 });
      }
      return makeResponse(
        config,
        200,
        wrapScreen(
          '(bk.action.core.Call, 35, "com.example.two_step_verification.entry", (bk.action.array.Make, "two_step_verification_context"), (bk.action.array.Make, "CTX_1"))',
        ),
      );
    };
    const m1 = createMobileClient({ axiosInstance: axios.create({ adapter: missingSecretAdapter }), retryDelayMs: 0 });
    const noSecret = await m1.auth.loginScreenFlow({ uid: '1001', password: 'pw' });
    expect(noSecret.success).toBe(false);
    expect(noSecret.error).toContain('twoFactorSecret');

    const dualAdapter: AxiosAdapter = async (config) => {
      if ((config.url ?? '').endsWith('/pwd_key_fetch')) {
        return makeResponse(config, 200, { public_key: PUBLIC_PEM, key_id: 1 });
      }
      return makeResponse(config, 200, { error: { code: 406, message: 'bad' }, access_token: 'leak' });
    };
    const m2 = createMobileClient({ axiosInstance: axios.create({ adapter: dualAdapter }), retryDelayMs: 0 });
    expect((await m2.auth.loginRestFlow({ uid: '1001', password: 'pw' })).success).toBe(false);

    const rejectPostAdapter: AxiosAdapter = async (config) => {
      const url = config.url ?? '';
      if (url.endsWith('/me/photos')) return makeResponse(config, 200, { id: 'p_keep' });
      return makeResponse(config, 200, { errors: [{ message: 'policy rejected' }] });
    };
    const m3 = createMobileClient({ axiosInstance: axios.create({ adapter: rejectPostAdapter }), retryDelayMs: 0 });
    const rejected = await m3.posts.createPersonalPost({
      actorId: '1001',
      message: 'nope',
      rankerRequestId: 'r1',
      mediaPaths: [keepImg],
      removeMediaAfterSuccess: true,
    });
    expect(rejected.state).toBe('rejected');
    expect(existsSync(keepImg)).toBe(true);
  });

  it('catches REST 2FA rejections/invalid TOTP secrets without leaking secret characters', async () => {
    const mfa406 = {
      error: {
        code: 406,
        message: 'two-factor challenge',
        error_data: { login_first_factor: 'FF_TOK', uid: 555002 },
      },
    };
    const badTotpAdapter: AxiosAdapter = async (config) => {
      if ((config.url ?? '').endsWith('/pwd_key_fetch')) {
        return makeResponse(config, 200, { public_key: PUBLIC_PEM, key_id: 2 });
      }
      return makeResponse(config, 406, mfa406);
    };
    const mBad = createMobileClient({ axiosInstance: axios.create({ adapter: badTotpAdapter }), retryDelayMs: 0 });
    const badRes = await mBad.auth.loginRestFlow({
      uid: '555002',
      password: 'pw',
      twoFactorSecret: 'INVALID$SECRET',
    });
    expect(badRes.success).toBe(false);
    expect(badRes.error).toBe('Failed to generate TOTP code');
    expect(badRes.error).not.toContain('$');

    let loginCalls = 0;
    const netFailAdapter: AxiosAdapter = async (config) => {
      if ((config.url ?? '').endsWith('/pwd_key_fetch')) {
        return makeResponse(config, 200, { public_key: PUBLIC_PEM, key_id: 2 });
      }
      loginCalls += 1;
      if (loginCalls === 1) return makeResponse(config, 406, mfa406);
      return makeResponse(config, 503, 'step-2 gateway error');
    };
    const mNet = createMobileClient({ axiosInstance: axios.create({ adapter: netFailAdapter }), retryDelayMs: 0 });
    const netRes = await mNet.auth.loginRestFlow({
      uid: '555002',
      password: 'pw',
      twoFactorSecret: TOTP_SECRET,
    });
    expect(netRes.success).toBe(false);
  });

  it('rejects screen login inline errors and concurrent token rotation during cookie fetch', async () => {
    const inlineErrAdapter: AxiosAdapter = async (config) => {
      if ((config.url ?? '').endsWith('/pwd_key_fetch')) {
        return makeResponse(config, 200, { public_key: PUBLIC_PEM, key_id: 3 });
      }
      return makeResponse(config, 200, {
        ...wrapScreen('(bk.action.session.Save, "{\\"access_token\\":\\"SHOULD_IGNORE\\"}")'),
        errors: [{ message: 'login denied' }],
      });
    };
    const mErr = createMobileClient({ axiosInstance: axios.create({ adapter: inlineErrAdapter }), retryDelayMs: 0 });
    expect((await mErr.auth.loginScreenFlow({ uid: '1001', password: 'pw' })).success).toBe(false);

    const holder: { client?: ReturnType<typeof createMobileClient> } = {};
    const raceAdapter: AxiosAdapter = async (config) => {
      const url = config.url ?? '';
      const body = typeof config.data === 'string' ? config.data : '';
      if (url.endsWith('/pwd_key_fetch')) {
        return makeResponse(config, 200, { public_key: PUBLIC_PEM, key_id: 3 });
      }
      if (body.includes('2000000000001001')) {
        return makeResponse(config, 200, wrapScreen('(bk.action.session.Save, "{\\"access_token\\":\\"TOK_OLD\\"}")'));
      }
      holder.client?.setAccessToken('TOK_CONCURRENT_OTHER');
      return makeResponse(config, 200, { data: { native_templates_async: { native_template_bundles: [] } } });
    };
    const raceClient = createMobileClient({ axiosInstance: axios.create({ adapter: raceAdapter }), retryDelayMs: 0 });
    holder.client = raceClient;
    const raceRes = await raceClient.auth.loginScreenFlow({ uid: '1001', password: 'pw' });
    expect(raceRes.success).toBe(false);
  });

  it('parses string/prefixed video handshake, rejects unsafe entityHash, and enforces maxBytes on imageBytes', async () => {
    const adapter: AxiosAdapter = async (config) =>
      makeResponse(config, 200, 'for (;;);{"dc":"edge-str","offset":"0"}');
    const mobile = createMobileClient({ axiosInstance: axios.create({ adapter }), retryDelayMs: 0 });

    const conn = await mobile.upload.connectVideoUploadServer({
      entityHash: 'abc123_def.456',
      entityDigest: 'digest',
      startOffset: 0,
      endOffset: 10,
      timestamp: 1700000000,
      videoWaterfallId: 'wf1',
      videoId: 'v1',
    });
    expect(conn).toEqual({ success: true, dc: 'edge-str', offset: 0 });

    const badConn = await mobile.upload.connectVideoUploadServer({
      entityHash: '../../evil?x=1',
      entityDigest: 'digest',
      startOffset: 0,
      endOffset: 10,
      timestamp: 1700000000,
      videoWaterfallId: 'wf1',
      videoId: 'v1',
    });
    expect(badConn.success).toBe(false);

    const badChunk = await mobile.upload.uploadVideoChunk({
      entityHash: 'bad..hash',
      startOffset: 0,
      endOffset: 4,
      timestamp: 1700000000,
      fullWaterfallId: 'wf1',
      videoData: Buffer.from([1, 2, 3, 4]),
      offset: 0,
    });
    expect(badChunk.success).toBe(false);

    const tooBig = await mobile.upload.uploadPhoto({
      imageBytes: Buffer.from([1, 2, 3, 4, 5]),
      maxBytes: 4,
    });
    expect(tooBig.success).toBe(false);
    const badLimit = await mobile.upload.uploadPhoto({
      imageBytes: Buffer.from([1, 2]),
      maxBytes: 0,
    });
    expect(badLimit.success).toBe(false);
  });
});
