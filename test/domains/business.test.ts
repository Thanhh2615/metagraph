import axios, { AxiosHeaders, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { mergeWireProfile } from '../../src/core/protocol/wire-profile.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import { HttpTransport } from '../../src/core/transport/http-transport.js';
import type { MailInbox } from '../../src/core/transport/contracts.js';
import { isRecord } from '../../src/core/utils/guard.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import type { OperationSpec } from '../../src/registry/types.js';
import { validateManifestDocument, validateRegistryBundle } from '../../src/registry/validator.js';
import relayFlagsDoc from '../../registry/presets/relay-flags.json' with { type: 'json' };
import businessManifestDoc from '../../registry/web/business.json' with { type: 'json' };
import type { DomainContext } from '../../src/domains/_shared/context.js';
import { summarizeAccountQuality } from '../../src/domains/business/quality.js';
import { BusinessTokenStore } from '../../src/domains/business/token-store.js';
import { BusinessGraphClient } from '../../src/domains/business/graph-client.js';
import {
  acceptInvitation,
  addBackupUser,
  addPagesToAssetGroup,
  assignPageToAgency,
  assignUserToAsset,
  claimPage,
  claimPages,
  createAssetGroup,
  createAssetGroupWithPages,
  createBusinessAccount,
  getAccountQuality,
  getBusinessDetail,
  getBusinessInfo,
  listBusinesses,
  listDisabledPages,
  listOwnedPages,
  listUserPagePermissions,
  loadOverview,
  reactivateProfile,
  removePage,
  removePages,
  renameBusiness,
} from '../../src/domains/business/assets.js';
import { createBusinessDomain } from '../../src/domains/business/index.js';

async function createBusinessTestContext(adapterImpl: AxiosAdapter, mailInbox?: MailInbox) {
  const profile = mergeWireProfile();
  const captured: Array<{ readonly url: string; readonly method: string; readonly headers: Record<string, unknown>; readonly params: Record<string, unknown>; readonly body: string }> = [];
  const adapter = vi.fn<AxiosAdapter>(async (config: InternalAxiosRequestConfig) => {
    captured.push({
      url: config.url ?? '',
      method: (config.method ?? 'get').toUpperCase(),
      headers: { ...(config.headers ?? {}) },
      params: { ...(config.params as Record<string, unknown> | undefined) },
      body: String(config.data ?? ''),
    });
    return adapterImpl(config);
  });
  const client = axios.create({ adapter });
  const http = new HttpTransport({ axiosInstance: client, profile, baseRetryDelayMs: 0 });
  const session = new SessionStore({
    profile,
    cookies: [
      { name: profile.cookies.userId, value: '1000444555' },
      { name: profile.cookies.activeActorId, value: '1000444555' },
    ],
    fetcher: async () => ({
      tokens: {
        csrfToken: 'csrf-biz-tok',
        lsdToken: 'lsd-biz-tok',
        rev: '404',
        hsi: '888',
        hasteSession: 'hs-biz',
      },
    }),
  });
  const registry = await OperationRegistry.create({
    bundled: {
      presets: relayFlagsDoc.presets,
      operations: businessManifestDoc.operations as Record<string, OperationSpec>,
    },
  });
  const executor = new GraphExecutor({ registry, session, httpTransport: http, profile });
  const ctx: DomainContext = { executor, profile, session, http, ...(mailInbox !== undefined ? { mailInbox } : {}) };
  return { ctx, captured, profile };
}

describe('domains/business/quality', () => {
  const DAY_MS = 86_400_000;
  const NOW_MS = 1_750_000_000_000;

  it('classifies active, limited, appealable with 180-day deadline, permanently disabled, and unknown statuses', () => {
    const active = summarizeAccountQuality(
      { data: { status: 'ACTIVE', summary: 'No advertising issues' } },
      NOW_MS,
      '9001001',
    );
    expect(active.status).toBe('active');
    expect(active.businessId).toBe('9001001');

    const limited = summarizeAccountQuality(
      { restriction_state: 'ADVERTISING_ACCESS_RESTRICTED', is_restricted: true },
      NOW_MS,
    );
    expect(limited.status).toBe('restricted_limited');

    const restrictedAtSec = Math.floor((NOW_MS - 30 * DAY_MS) / 1000);
    const appealable = summarizeAccountQuality(
      {
        decision: 'Restricted',
        action_prompt: 'You can request review before deadline',
        restricted_time: restrictedAtSec,
      },
      NOW_MS,
    );
    expect(appealable.status).toBe('restricted_appealable');
    expect(appealable.appealDaysRemaining).toBe(150);
    expect(appealable.appealExpired).toBe(false);
    expect(appealable.appealDeadlineMs).toBe(restrictedAtSec * 1000 + 180 * DAY_MS);

    const expiredSec = Math.floor((NOW_MS - 200 * DAY_MS) / 1000);
    const expiredAppeal = summarizeAccountQuality(
      { status: 'Request review to confirm identity', restricted_at: expiredSec },
      NOW_MS,
    );
    expect(expiredAppeal.status).toBe('restricted_appealable');
    expect(expiredAppeal.appealDaysRemaining).toBe(0);
    expect(expiredAppeal.appealExpired).toBe(true);

    const permanent = summarizeAccountQuality(
      { verdict: 'Advertising access permanently restricted. You cannot request another review.' },
      NOW_MS,
    );
    expect(permanent.status).toBe('permanently_disabled');

    expect(summarizeAccountQuality(null, NOW_MS).status).toBe('unknown');
    expect(summarizeAccountQuality({}, NOW_MS).status).toBe('unknown');
  });

  it('bounds traversal to maxDepth=12, maxPaths=1000, and guards against circular objects', () => {
    let deep: Record<string, unknown> = { status: 'permanently restricted' };
    for (let i = 0; i < 15; i += 1) {
      deep = { nested: deep };
    }
    const tooDeep = summarizeAccountQuality(deep, NOW_MS);
    expect(tooDeep.status).toBe('unknown');

    const wide: Record<string, string> = {};
    for (let i = 0; i < 1105; i += 1) {
      wide[`k_${i}`] = `value_${i}`;
    }
    wide['z_late_status'] = 'permanently restricted';
    const bounded = summarizeAccountQuality(wide, NOW_MS);
    expect(bounded.scannedCount).toBeLessThanOrEqual(1000);
    expect(bounded.truncated).toBe(true);
    expect(bounded.status).toBe('unknown');

    const cyclic: Record<string, unknown> = { note: 'Advertising access restricted' };
    cyclic['self'] = cyclic;
    expect(summarizeAccountQuality(cyclic, NOW_MS).status).toBe('restricted_limited');
  });
});

describe('domains/business/token-store and graph-client', () => {
  it('requires explicit businessId, deduplicates token fetches via SingleFlight, caches with TTL, and extracts ads token', async () => {
    let settingsCalls = 0;
    let currentTime = 1_000_000;
    const { ctx, profile } = await createBusinessTestContext(async (config) => {
      const body = String(config.data ?? '');
      if (config.url?.includes(profile.paths.bootloader) || config.url === `${profile.origins.business}/`) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: '<script>window.__ADS="TOK_ADSabcdefghijklmnopqrstuvwx1234";</script>',
          config,
        };
      }
      if (body.includes('BusinessSettingsConfigProviderQuery')) {
        settingsCalls += 1;
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { business: { settings_config: { apiAccessToken: `tok_biz_${settingsCalls}` } } } }),
          config,
        };
      }
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: '{}', config };
    });

    const store = new BusinessTokenStore(ctx, { ttlMs: 10_000, now: () => currentTime });
    await expect(store.getToken()).rejects.toBeInstanceOf(MetaGraphError);

    const concurrent = await Promise.all([
      store.getToken({ businessId: '991122' }),
      store.getToken({ businessId: '991122' }),
      store.getToken({ businessId: '991122' }),
    ]);
    expect(concurrent.map((e) => e.token)).toEqual(['tok_biz_1', 'tok_biz_1', 'tok_biz_1']);
    expect(settingsCalls).toBe(1);

    currentTime += 11_000;
    const refreshed = await store.getToken({ businessId: '991122' });
    expect(refreshed.token).toBe('tok_biz_2');
    expect(settingsCalls).toBe(2);

    store.invalidate('business', '991122');
    const afterInvalidate = await store.getToken({ businessId: '991122' });
    expect(afterInvalidate.token).toBe('tok_biz_3');

    const adsToken = await store.getToken({ scope: 'ads' });
    expect(adsToken.token).toBe('TOK_ADSabcdefghijklmnopqrstuvwx1234');
  });

  it('supports bearer/query auth, retries once on expired token codes (190), paginates getAll, and rejects untrusted paging.next hosts', async () => {
    let tokenSeq = 0;
    let firstGraphAttempt = true;
    const { ctx, captured, profile } = await createBusinessTestContext(async (config) => {
      const body = String(config.data ?? '');
      if (body.includes('BusinessSettingsConfigProviderQuery')) {
        tokenSeq += 1;
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { business: { settings_config: { apiAccessToken: `tok_v${tokenSeq}` } } } }),
          config,
        };
      }
      const url = config.url ?? '';
      if (url.includes('/me/businesses')) {
        if (url.includes('page=2')) {
          return {
            status: 200, statusText: 'OK', headers: new AxiosHeaders(),
            data: JSON.stringify({ data: [{ id: 'b2', name: 'BM Two' }] }),
            config,
          };
        }
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: [{ id: 'b1', name: 'BM One' }],
            paging: { next: `${profile.origins.graph}/${profile.graphApiVersion}/me/businesses?page=2` },
          }),
          config,
        };
      }
      if (url.includes('/bad-host-list')) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: [{ id: 'b1' }],
            paging: { next: 'https://evil.attacker.invalid/steal?token=1' },
          }),
          config,
        };
      }
      if (url.includes('/retry-endpoint') && firstGraphAttempt) {
        firstGraphAttempt = false;
        return {
          status: 400, statusText: 'Bad Request', headers: new AxiosHeaders(),
          data: JSON.stringify({ error: { code: 190, message: 'Session has expired' } }),
          config,
        };
      }
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ ok: true }), config };
    });

    const store = new BusinessTokenStore(ctx);
    const graph = new BusinessGraphClient(ctx, store);

    const retried = await graph.post('retry-endpoint', {
      businessId: '991122',
      body: { name: 'Updated BM' },
    });
    expect(retried).toEqual({ ok: true });
    expect(tokenSeq).toBe(2);

    const queryRes = await graph.delete('asset-123', {
      businessId: '991122',
      authMode: 'query',
      origin: 'altGraph',
      params: { cascade: true },
    });
    expect(queryRes).toEqual({ ok: true });
    const delCall = captured.find((c) => c.url.includes('/asset-123'));
    expect(delCall?.url.startsWith(profile.origins.altGraph)).toBe(true);
    expect(delCall?.params['access_token']).toBe('tok_v2');

    const all = await graph.getAll('me/businesses', { businessId: '991122' });
    expect(all.map((b) => (isRecord(b) ? b['id'] : undefined))).toEqual(['b1', 'b2']);

    await expect(graph.getAll('bad-host-list', { businessId: '991122' })).rejects.toBeInstanceOf(MetaGraphError);
  });
});

describe('domains/business/assets and facade', () => {
  it('supports business reads, quality, asset mutations, suite 2FA claim, backup fallback, reg, invite, and manifest validation', async () => {
    let claimAttempts = 0;
    let backupPrimaryFailedOnce = false;
    const mailInbox: MailInbox = {
      waitForMessage: vi.fn(async () => ({
        from: 'security@example.invalid',
        subject: 'Code',
        body: 'Your confirmation code is 987654.',
        receivedAt: 1_750_000_000_000,
      })),
    };

    const { ctx, captured, profile } = await createBusinessTestContext(async (config) => {
      const url = config.url ?? '';
      const body = String(config.data ?? '');
      const method = (config.method ?? 'get').toUpperCase();

      if (url.includes(profile.paths.bootloader) || url === `${profile.origins.business}/`) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: '<script>window.__ADS="TOK_ADSabcdefghijklmnopqrstuvwx1234";</script>',
          config,
        };
      }
      if (url.includes(profile.paths.businessCreate)) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: `for (;;);${JSON.stringify({ payload: `${profile.origins.business}/settings/?business_id=77889900` })}`,
          config,
        };
      }
      if (body.includes('BusinessSettingsConfigProviderQuery')) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { business: { settings_config: { apiAccessToken: 'tok_bm_live' } } } }),
          config,
        };
      }
      if (body.includes('BusinessAccountInfoQuery')) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { business: { id: '991122', name: 'Core BM', num_business_user: 4, ad_account_creation_limit: 5, if_viewer_can_manage_business_info: { business_verification_status: 'verified' } } },
          }),
          config,
        };
      }
      if (body.includes('BusinessAccountQualityAssetViewQuery')) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { assetOwnerData: { status: 'ACTIVE', summary: 'No advertising issues' } } }),
          config,
        };
      }
      if (body.includes('BusinessSettingsClaimPageMutation')) {
        claimAttempts += 1;
        if (claimAttempts === 1) {
          return {
            status: 200, statusText: 'OK', headers: new AxiosHeaders(),
            data: JSON.stringify({
              data: { claim_page: null },
              errors: [{ code: 1357031, message: '2FA needed', description: JSON.stringify({ encrypted_context: 'enc_bm_2fa' }) }],
            }),
            config,
          };
        }
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { claim_page: { page: { id: '5001' } } } }), config };
      }
      if (body.includes('BusinessTwoStepVerificationRootQuery')) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { two_factor_login_default_method: { method: { method: 'EMAIL', method_representation: 'a***@example.invalid' } } } }),
          config,
        };
      }
      if (body.includes('BusinessTwoStepVerificationSendCodeMutation')) {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { send_code: { is_success: true } } }), config };
      }
      if (body.includes('BusinessTwoFactorValidateCodeMutation')) {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { validate_code: { is_code_valid: true } } }), config };
      }
      if (body.includes('BusinessAssignUserToAssetMutation') || body.includes('BusinessReactivateProfileMutation') || body.includes('BusinessAcceptInvitationMutation')) {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { ok: true } }), config };
      }

      if (url.includes('/me/businesses')) {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: [{ id: '991122', name: 'Core BM' }] }), config };
      }
      if (url.includes('/me/accounts')) {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: [{ id: '5001', name: 'Studio A', tasks: ['MANAGE'] }] }), config };
      }
      if (url.includes('/991122/owned_pages') && method === 'GET') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: [
              { id: '5001', name: 'Active Page', access_status: 'CONFIRMED', is_published: true },
              { id: '5002', name: 'Disabled Page', access_status: 'DISABLED', is_published: false },
            ],
          }),
          config,
        };
      }
      if (url.includes('/991122/owned_business_asset_groups')) {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ id: 'grp_1' }), config };
      }
      if (url.includes('/991122/business_users')) {
        if (url.startsWith(profile.origins.graph) && !backupPrimaryFailedOnce) {
          backupPrimaryFailedOnce = true;
          return { status: 400, statusText: 'Bad Request', headers: new AxiosHeaders(), data: JSON.stringify({ error: { code: 200, message: 'Fallback needed' } }), config };
        }
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ id: 'bu_1' }), config };
      }
      if (url.endsWith('/991122') && method === 'GET') {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ id: '991122', name: 'Core BM' }), config };
      }
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ success: true }), config };
    }, mailInbox);

    expect((await listBusinesses(ctx)).map((b) => b.id)).toEqual(['991122']);
    expect((await getBusinessDetail(ctx, '991122')).name).toBe('Core BM');
    expect((await getBusinessInfo(ctx, '991122')).adAccountCreationLimit).toBe(5);
    expect((await getAccountQuality(ctx, '991122', 1_750_000_000_000)).status).toBe('active');
    expect((await listUserPagePermissions(ctx)).map((p) => p.id)).toEqual(['5001']);
    expect((await listOwnedPages(ctx, '991122')).map((p) => p.id)).toEqual(['5001', '5002']);
    expect((await listDisabledPages(ctx, '991122')).map((p) => p.id)).toEqual(['5002']);

    const overview = await loadOverview(ctx, '991122', 1_750_000_000_000);
    expect(overview.ownedPages).toHaveLength(2);
    expect(overview.quality?.status).toBe('active');

    expect((await claimPage(ctx, { businessId: '991122', pageId: '5001', mode: 'api' })).success).toBe(true);
    const suiteClaim = await claimPage(ctx, {
      businessId: '991122', pageId: '5001', mode: 'suite', pollEmailOtp: true, pollIntervalMs: 0, maxPolls: 1,
    });
    expect(suiteClaim.success).toBe(true);
    expect(mailInbox.waitForMessage).toHaveBeenCalledTimes(1);

    expect((await claimPages(ctx, '991122', ['5001', '5002'], { mode: 'api' })).every((r) => r.success)).toBe(true);
    await expect(claimPages(ctx, '991122', ['5001', 'bad'])).rejects.toBeInstanceOf(MetaGraphError);

    expect((await removePage(ctx, { businessId: '991122', pageId: '5001' })).success).toBe(true);
    expect((await removePages(ctx, '991122', ['5001'])).every((r) => r.success)).toBe(true);
    expect((await assignPageToAgency(ctx, { businessId: '991122', pageId: '5001', agencyId: '880011' })).success).toBe(true);

    const createdGrp = await createAssetGroup(ctx, { businessId: '991122', name: 'Group A' });
    expect(createdGrp.id).toBe('grp_1');
    expect((await addPagesToAssetGroup(ctx, { assetGroupId: 'grp_1', pageIds: ['5001'] }, { businessId: '991122' })).success).toBe(true);
    const comboGrp = await createAssetGroupWithPages(ctx, { businessId: '991122', name: 'Group B', pageIds: ['5001'] });
    expect(comboGrp.id).toBe('grp_1');

    expect((await assignUserToAsset(ctx, { businessId: '991122', userId: '1000444555', assetId: '5001' })).success).toBe(true);
    expect((await reactivateProfile(ctx, '5002')).success).toBe(true);
    expect((await renameBusiness(ctx, '991122', 'Renamed BM')).success).toBe(true);

    const backupRes = await addBackupUser(ctx, { businessId: '991122', email: 'backup@example.invalid' });
    expect(backupRes.success).toBe(true);
    expect(captured.some((c) => c.url.startsWith(profile.origins.adsGraph) && c.url.includes('/business_users'))).toBe(true);

    const createdBm = await createBusinessAccount(ctx, { name: 'New Org', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.invalid' });
    expect(createdBm.id).toBe('77889900');

    const accepted = await acceptInvitation(ctx, { tokenOrUrl: `${profile.origins.business}/invitation/?token=ABCDEF1234567890abcd` });
    expect(accepted.success).toBe(true);
    await expect(acceptInvitation(ctx, { tokenOrUrl: 'https://evil.invalid/invitation/?token=ABCDEF1234567890abcd' })).rejects.toBeInstanceOf(MetaGraphError);

    const ownedGetCount = captured.filter((c) => c.url.includes('/991122/owned_pages') && c.method === 'GET').length;
    // listOwnedPages + listDisabledPages + loadOverview(1x) = 3 calls (never 4)
    expect(ownedGetCount).toBe(3);

    const facade = createBusinessDomain(ctx);
    expect(typeof facade.getToken).toBe('function');
    expect(typeof facade.summarizeQuality).toBe('function');
    expect(typeof facade.loadOverview).toBe('function');

    const knownPresets = new Set(Object.keys(relayFlagsDoc.presets));
    const manifest = validateManifestDocument(businessManifestDoc, knownPresets);
    expect(Object.keys(manifest.operations)).toHaveLength(10);
    expect(validateRegistryBundle({ presets: relayFlagsDoc.presets, operations: manifest.operations })).toEqual([]);
  });

  it('rejects empty REST/GraphQL payloads instead of returning false-positive success', async () => {
    const { ctx } = await createBusinessTestContext(async (config) => {
      const body = String(config.data ?? '');
      if (body.includes('BusinessSettingsConfigProviderQuery')) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { business: { settings_config: { apiAccessToken: 'tok_bm_empty_chk' } } } }),
          config,
        };
      }
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: '{}', config };
    });

    expect((await createAssetGroup(ctx, { businessId: '991122', name: 'Empty' })).success).toBe(false);
    expect((await reactivateProfile(ctx, '5002')).success).toBe(false);
  });

  it('refreshes stale query access_token baked into paging.next, trims invalidate IDs, blocks assetGroupId traversal, and keeps active quality deadline-free', async () => {
    let tokSeq = 0;
    let page2Attempt = 0;
    let httpCallsBeforeGuard = 0;
    const { ctx, captured, profile } = await createBusinessTestContext(async (config) => {
      const url = config.url ?? '';
      const body = String(config.data ?? '');
      if (body.includes('BusinessSettingsConfigProviderQuery')) {
        tokSeq += 1;
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { business: { settings_config: { apiAccessToken: `tok_q_${tokSeq}` } } } }),
          config,
        };
      }
      if (url.includes('/me/businesses')) {
        const paramsObj = (config.params as Record<string, unknown> | undefined) ?? {};
        const queryTok = new URL(url, profile.origins.graph).searchParams.get('access_token') ?? paramsObj['access_token'];
        if (url.includes('page=2')) {
          page2Attempt += 1;
          expect(queryTok).not.toBe('stale_tok');
          if (page2Attempt === 1) {
            expect(queryTok).toBe('tok_q_1');
            return {
              status: 400, statusText: 'Bad Request', headers: new AxiosHeaders(),
              data: JSON.stringify({ error: { code: 190, message: 'Expired query token' } }),
              config,
            };
          }
          expect(queryTok).toBe('tok_q_2');
          return {
            status: 200, statusText: 'OK', headers: new AxiosHeaders(),
            data: JSON.stringify({ data: [{ id: 'b2', name: 'BM Refreshed' }] }),
            config,
          };
        }
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: [{ id: 'b1', name: 'BM First' }],
            paging: { next: `${profile.origins.graph}/${profile.graphApiVersion}/me/businesses?page=2&access_token=stale_tok` },
          }),
          config,
        };
      }
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ ok: true }), config };
    });

    const store = new BusinessTokenStore(ctx);
    const graph = new BusinessGraphClient(ctx, store);
    await store.getToken({ businessId: '991122' });
    store.invalidate('business', ' 991122 ');
    expect((await store.getToken({ businessId: '991122' })).token).toBe('tok_q_2');
    // Reset seq expectation after invalidate check: tokSeq is 2 right now -> on page2 retry it refreshes to tok_q_3!
    store.invalidate('business', '991122');
    tokSeq = 0;

    const all = await graph.getAll('me/businesses', { businessId: '991122', authMode: 'query' });
    expect(all.map((b) => (isRecord(b) ? b['id'] : undefined))).toEqual(['b1', 'b2']);

    httpCallsBeforeGuard = captured.length;
    await expect(addPagesToAssetGroup(ctx, { assetGroupId: '../other/edge?foo=1', pageIds: ['5001'] }, { businessId: '991122' })).rejects.toBeInstanceOf(MetaGraphError);
    expect(captured.length).toBe(httpCallsBeforeGuard);

    const activeWithCreated = summarizeAccountQuality(
      { status: 'ACTIVE', summary: 'No advertising issues', created_time: 1_700_000_000 },
      1_750_000_000_000,
    );
    expect(activeWithCreated.status).toBe('active');
    expect(activeWithCreated.restrictedAtMs).toBeUndefined();
    expect(activeWithCreated.appealDeadlineMs).toBeUndefined();
    expect(activeWithCreated.appealExpired).toBeUndefined();

    const unknownWithCreated = summarizeAccountQuality({ created_time: 1_700_000_000 }, 1_750_000_000_000);
    expect(unknownWithCreated.status).toBe('unknown');
    expect(unknownWithCreated.appealDeadlineMs).toBeUndefined();
  });
});
