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
import accountManifestDoc from '../../registry/web/account.json' with { type: 'json' };
import pagesManifestDoc from '../../registry/web/pages.json' with { type: 'json' };
import type { DomainContext } from '../../src/domains/_shared/context.js';
import {
  getPageAbout,
  getPageBasicInfo,
  getPageBusinessInsight,
  getPageDashboardInsights,
  getPageTimelineIntro,
  getPageTransparency,
  listDeactivatedPages,
  listManagedPages,
  listPageVideos,
  listSwitcherPages,
  searchPageAds,
  searchPageCategories,
  searchPages,
} from '../../src/domains/pages/list.js';
import {
  changePageName,
  createPage,
  deletePage,
  deletePagePhoto,
  followPage,
  inviteFriendsToLikePage,
  invitePostLikersToLikePage,
  likePage,
  reactivatePage,
  removePageCoverPhoto,
  setPageCustomCta,
  switchToPage,
  updatePageAddress,
  updatePageCategory,
  updatePageCountryRestrictions,
  updatePageEmail,
  updatePagePhone,
  updatePageSetting,
} from '../../src/domains/pages/manage.js';
import {
  getAdminPermissions,
  inviteAdmin,
  listAdminInvites,
  removeAdmin,
  respondAdminInvite,
} from '../../src/domains/pages/roles.js';
import { createPagesDomain } from '../../src/domains/pages/index.js';

interface CapturedCall {
  readonly url: string;
  readonly method: string;
  readonly friendlyName: string;
  readonly variables: Record<string, unknown>;
  readonly body: string;
}

function decodeCall(config: InternalAxiosRequestConfig): CapturedCall {
  const body = String(config.data ?? '');
  const params = new URLSearchParams(body);
  const parsedVars: unknown = JSON.parse(params.get('variables') ?? '{}');
  return {
    url: config.url ?? '',
    method: (config.method ?? 'get').toUpperCase(),
    friendlyName: params.get('req_friendly_name') ?? '',
    variables: isRecord(parsedVars) ? parsedVars : {},
    body,
  };
}

async function createPagesTestContext(adapterImpl: AxiosAdapter, mailInbox?: MailInbox) {
  const profile = mergeWireProfile();
  const captured: CapturedCall[] = [];
  const adapter = vi.fn<AxiosAdapter>(async (config) => {
    captured.push(decodeCall(config));
    return adapterImpl(config);
  });
  const client = axios.create({ adapter });
  const http = new HttpTransport({ axiosInstance: client, profile, baseRetryDelayMs: 0 });
  const session = new SessionStore({
    profile,
    cookies: [
      { name: profile.cookies.userId, value: '1000333444' },
      { name: profile.cookies.activeActorId, value: '1000333444' },
    ],
    fetcher: async () => ({
      tokens: {
        csrfToken: 'csrf-page-tok',
        lsdToken: 'lsd-page-tok',
        rev: '303',
        hsi: '777',
        hasteSession: 'hs-page',
      },
    }),
  });
  const registry = await OperationRegistry.create({
    bundled: {
      presets: relayFlagsDoc.presets,
      operations: {
        ...(pagesManifestDoc.operations as Record<string, OperationSpec>),
        'account.switchProfile': (accountManifestDoc.operations as Record<string, OperationSpec>)['account.switchProfile'] as OperationSpec,
      },
    },
  });
  const executor = new GraphExecutor({ registry, session, httpTransport: http, profile });
  const ctx: DomainContext = { executor, profile, session, http, ...(mailInbox !== undefined ? { mailInbox } : {}) };
  return { ctx, captured, session, profile };
}

describe('domains/pages/list', () => {
  it('lists managed/switcher/deactivated pages and paginates search, videos, and ads', async () => {
    let switcherCalls = 0;
    const { ctx, captured } = await createPagesTestContext(async (config) => {
      const friendly = new URLSearchParams(String(config.data ?? '')).get('req_friendly_name') ?? '';
      if (friendly === 'PageLaunchpointListQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { viewer: { managed_profiles: { edges: [{ node: { id: '5001', name: 'Studio A' } }] } } },
          }),
          config,
        };
      }
      if (friendly === 'PageProfileSwitcherListPaginationQuery') {
        switcherCalls += 1;
        const page = switcherCalls === 1
          ? { edges: [{ node: { id: '5001', name: 'Studio A' } }], page_info: { has_next_page: true, end_cursor: 'c1' } }
          : { edges: [{ node: { id: '5002', name: 'Studio B' } }], page_info: { has_next_page: false } };
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { viewer: { actor: { profiles: page } } } }),
          config,
        };
      }
      if (friendly === 'PageSearchPaginatedResultsQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { serpResponse: { results: { edges: [{ node: { id: '6001', name: 'Coffee Hub' } }], page_info: { has_next_page: false } } } },
          }),
          config,
        };
      }
      if (friendly === 'PageChannelVideosPaginationQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { node: { all_videos: { edges: [{ node: { id: '7001', title: 'Intro' } }], page_info: { has_next_page: false } } } },
          }),
          config,
        };
      }
      if (friendly === 'PageAdLibrarySearchPaginationQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { ad_library_main: { search_results_connection: { edges: [{ node: { ad_archive_id: '8001' } }], page_info: { has_next_page: false } } } },
          }),
          config,
        };
      }
      if (friendly === 'PageReactivateProfileRootQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { viewer: { deactivated_profiles: [{ id: '9001', name: 'Archived Page' }] } },
          }),
          config,
        };
      }
      if (friendly === 'PageCategoriesDataSourceQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { categories: [{ id: 'cat_1', name: 'Software' }] } }),
          config,
        };
      }
      return {
        status: 200, statusText: 'OK', headers: new AxiosHeaders(),
        data: JSON.stringify({ data: { node: { id: '5001', name: 'Studio A' } } }),
        config,
      };
    });

    expect((await listManagedPages(ctx)).map((p) => p.id)).toEqual(['5001']);
    const switched = await listSwitcherPages(ctx);
    expect(switched.items.map((p) => p.id)).toEqual(['5001', '5002']);

    const searched = await searchPages(ctx, 'coffee');
    expect(searched.items.map((p) => p.id)).toEqual(['6001']);
    const searchVars = captured.find((c) => c.friendlyName === 'PageSearchPaginatedResultsQuery')?.variables;
    expect(JSON.stringify(searchVars)).not.toContain('0.6157138304139449');

    expect((await listPageVideos(ctx, '5001')).items.map((v) => v.id)).toEqual(['7001']);
    expect((await searchPageAds(ctx, { keyword: 'coffee', countries: ['US'] })).items.map((a) => a.id)).toEqual(['8001']);
    expect((await listDeactivatedPages(ctx)).map((p) => p.id)).toEqual(['9001']);
    expect(await searchPageCategories(ctx, 'soft')).toHaveLength(1);

    expect(await getPageBasicInfo(ctx, '5001')).toMatchObject({ id: '5001' });
    expect(await getPageAbout(ctx, '5001')).toBeDefined();
    expect(await getPageTimelineIntro(ctx, '5001')).toBeDefined();
    expect(await getPageTransparency(ctx, '5001')).toBeDefined();
    expect(await getPageBusinessInsight(ctx, '5001', 'PAGE_VIEWS', 'TOTAL')).toBeDefined();
    expect(await getPageDashboardInsights(ctx, '5001')).toBeDefined();

    await expect(getPageBasicInfo(ctx, 'bad-id')).rejects.toBeInstanceOf(MetaGraphError);
  });
});

describe('domains/pages/manage', () => {
  it('handles page lifecycle, profile updates, engagement, switching, and name-change 2FA parsing', async () => {
    let reauthSuccess = true;
    const { ctx, captured, session, profile } = await createPagesTestContext(async (config) => {
      const body = String(config.data ?? '');
      if (config.url?.includes(profile.paths.accountNameChange)) {
        const params = new URLSearchParams(body);
        if (params.get('pseudonymous_name') === 'Needs Verify') {
          return {
            status: 200, statusText: 'OK', headers: new AxiosHeaders(),
            data: `for (;;);${JSON.stringify({
              jsmods: {
                require: [['ServerRedirect', null, null, ['https://example.invalid/checkpoint/?encrypted_context=enc_ctx_99']]],
              },
            })}`,
            config,
          };
        }
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: 'for (;;);{"payload":{"ok":true}}', config };
      }

      const friendly = new URLSearchParams(body).get('req_friendly_name') ?? '';
      if (friendly === 'PageProfileCreationMutation') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { additional_profile_create: { page: { id: '5501' }, additional_profile: { id: '5502' } } } }),
          config,
        };
      }
      if (friendly === 'PageDeletionPasswordReauthMutation') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { reauth: { reauth_is_successful: reauthSuccess } } }),
          config,
        };
      }
      if (friendly === 'PageDeleteAccountMutation') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { delete_account: { deleted: true } } }),
          config,
        };
      }
      const switchOp = (accountManifestDoc.operations as Record<string, OperationSpec>)['account.switchProfile'];
      if ((switchOp !== undefined && friendly === switchOp.friendlyName) || body.includes('account.switchProfile')) {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { switch_profile: { profile: { id: '5501' } } } }),
          config,
        };
      }
      return {
        status: 200, statusText: 'OK', headers: new AxiosHeaders(),
        data: JSON.stringify({ data: { ok: true, id: '5501' } }),
        config,
      };
    });

    const created = await createPage(ctx, { name: 'Studio Nova', categories: ['Software'], bio: 'Build' });
    expect(created.pageId).toBe('5501');

    reauthSuccess = false;
    const failedDel = await deletePage(ctx, { pageId: '5501', password: 'wrong' });
    expect(failedDel.success).toBe(false);
    expect(captured.some((c) => c.friendlyName === 'PageDeleteAccountMutation')).toBe(false);

    reauthSuccess = true;
    const okDel = await deletePage(ctx, { pageId: '5501', password: 'secret' });
    expect(okDel.success).toBe(true);
    expect(captured.some((c) => c.friendlyName === 'PageDeleteAccountMutation')).toBe(true);

    expect((await reactivatePage(ctx, '5501')).success).toBe(true);
    const renameChallenge = await changePageName(ctx, { newName: 'Needs Verify', password: 'secret' });
    expect(renameChallenge.twoFactorRequired).toBe(true);
    expect(renameChallenge.encryptedContext).toBe('enc_ctx_99');

    const renameOk = await changePageName(ctx, { newName: 'Studio Clean', password: 'secret' });
    expect(renameOk.success).toBe(true);

    expect((await updatePageCategory(ctx, '5501', ['101'])).success).toBe(true);
    expect((await updatePageAddress(ctx, { pageId: '5501', street: '1 Main St', city: 'Austin' })).success).toBe(true);
    expect((await updatePagePhone(ctx, { pageId: '5501', phoneNumber: '15551234' })).success).toBe(true);
    expect((await updatePageEmail(ctx, '5501', 'team@example.invalid')).success).toBe(true);
    expect((await updatePageCountryRestrictions(ctx, { pageId: '5501', countries: ['US'], mode: 'WHITELIST' })).success).toBe(true);
    expect((await setPageCustomCta(ctx, { pageId: '5501', ctaType: 'WATCH_NOW', destinationValue: 'https://example.invalid' })).success).toBe(true);
    expect((await updatePageSetting(ctx, { pageId: '5501', settingKey: 'AGE_RESTRICTIONS', settingValue: '18+' })).success).toBe(true);
    expect((await removePageCoverPhoto(ctx, '5501')).success).toBe(true);
    expect((await deletePagePhoto(ctx, '5501', '9901', { isProfilePic: true })).success).toBe(true);
    expect((await likePage(ctx, '5501')).success).toBe(true);
    expect((await followPage(ctx, '5501')).success).toBe(true);
    expect((await inviteFriendsToLikePage(ctx, '5501', ['1001', '1002'])).success).toBe(true);
    expect((await invitePostLikersToLikePage(ctx, '5501', '2001', '3001')).success).toBe(true);

    const switched = await switchToPage(ctx, { targetActorId: '5501', useRestFallback: true });
    expect(switched.activeActorId).toBe('5501');
    expect(session.getActiveActorId()).toBe('5501');

    await expect(inviteFriendsToLikePage(ctx, '5501', [])).rejects.toBeInstanceOf(MetaGraphError);
    await expect(inviteFriendsToLikePage(ctx, '5501', ['1001', 'bad'])).rejects.toBeInstanceOf(MetaGraphError);
  });
});

describe('domains/pages/roles and facade', () => {
  it('queries admins/invites, executes reauth + invite/respond/remove with optional MailInbox OTP, and validates manifest', async () => {
    let reauthOk = true;
    let challengeRequired = false;
    const mailInbox: MailInbox = {
      waitForMessage: vi.fn(async () => ({
        from: 'security@example.invalid',
        subject: 'Verification code',
        body: 'Your security code is 654321.',
        receivedAt: 1_700_000_000_000,
      })),
    };

    const { ctx, captured, profile } = await createPagesTestContext(async (config) => {
      const friendly = new URLSearchParams(String(config.data ?? '')).get('req_friendly_name') ?? '';
      if (friendly === 'PageAdminPermissionsRootQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              viewer: {
                actor: {
                  core_app_admins_for_additional_profile: {
                    edges: [{ node: { admin_type: 'CORE_APP_EDITOR', admin_profile: { id: '7001', name: 'Editor One' } } }],
                    page_info: { has_next_page: false },
                  },
                },
              },
            },
          }),
          config,
        };
      }
      if (friendly === 'PageAdminInvitesRootQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              user: {
                profile_admin_invites: [
                  { profile_admin_invite_id: 'inv_1', target_profile_for_admin_invite: { id: '5001', name: 'Studio A' } },
                ],
              },
            },
          }),
          config,
        };
      }
      if (friendly === 'PageAdminReauthPasswordStepQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { viewer: { is_fwa_user: false } } }),
          config,
        };
      }
      if (friendly === 'PageAdminMarkReauthedMutation') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { admin_management_mark_reauthed: { reauth_is_successful: reauthOk } } }),
          config,
        };
      }
      if (friendly === 'PageCoreAppAdminInviteMutation') {
        if (challengeRequired) {
          return {
            status: 200, statusText: 'OK', headers: new AxiosHeaders(),
            data: JSON.stringify({
              data: { profile_plus_core_admin_invite: null },
              errors: [{ code: 1357031, message: 'Two-step needed', description: JSON.stringify({ encrypted_context: 'enc_admin_2fa' }) }],
            }),
            config,
          };
        }
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { profile_plus_core_admin_invite: { invited: true } } }),
          config,
        };
      }
      if (friendly === 'PageAcceptOrDeclineAdminInviteMutation') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { accept_or_decline_profile_plus_admin_invite: { success: true } } }),
          config,
        };
      }
      if (friendly === 'PageRemoveCoreAppAdminMutation') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { remove_core_app_admin: { removed: true } } }),
          config,
        };
      }
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { ok: true } }), config };
    }, mailInbox);

    const admins = await getAdminPermissions(ctx, '5001');
    expect(admins).toHaveLength(1);
    expect(admins[0]?.id).toBe('7001');

    const invites = await listAdminInvites(ctx, '1000333444');
    expect(invites.map((i) => i.inviteId)).toEqual(['inv_1']);

    reauthOk = false;
    const abortedInvite = await inviteAdmin(ctx, { pageId: '5001', targetUserId: '7001', password: 'pw' });
    expect(abortedInvite.invited).toBe(false);
    expect(captured.some((c) => c.friendlyName === 'PageCoreAppAdminInviteMutation')).toBe(false);

    reauthOk = true;
    const reauthCall = captured.find((c) => c.friendlyName === 'PageAdminMarkReauthedMutation');
    expect(JSON.stringify(reauthCall?.variables)).toContain(`${profile.formKeys.passwordPrefix}:0:`);

    challengeRequired = true;
    const challenged = await inviteAdmin(ctx, { pageId: '5001', targetUserId: '7001', password: 'pw', roleType: 'FULL_CONTROL' });
    expect(challenged.twoFactorRequired).toBe(true);
    expect(challenged.encryptedContext).toBe('enc_admin_2fa');

    challengeRequired = false;
    const invitedOk = await inviteAdmin(ctx, { pageId: '5001', targetUserId: '7001', password: 'pw', roleType: 'PARTIAL_ACCESS' });
    expect(invitedOk.invited).toBe(true);

    expect((await respondAdminInvite(ctx, { inviteId: 'inv_1', accept: true, pageId: '5001' })).success).toBe(true);
    const removed = await removeAdmin(ctx, { pageId: '5001', adminId: '7001', password: 'pw', pollEmailOtp: true, pollIntervalMs: 0, maxPolls: 1 });
    expect(removed.success).toBe(true);
    expect(mailInbox.waitForMessage).toHaveBeenCalledTimes(1);

    const facade = createPagesDomain(ctx);
    expect(typeof facade.listManaged).toBe('function');
    expect(typeof facade.inviteAdmin).toBe('function');
    expect(typeof facade.switchTo).toBe('function');

    const knownPresets = new Set(Object.keys(relayFlagsDoc.presets));
    const manifest = validateManifestDocument(pagesManifestDoc, knownPresets);
    expect(Object.keys(manifest.operations)).toHaveLength(37);
    expect(validateRegistryBundle({ presets: relayFlagsDoc.presets, operations: manifest.operations })).toEqual([]);
  });

  it('extracts search view_model edges and rejects empty mutation payloads', async () => {
    const { ctx } = await createPagesTestContext(async (config) => {
      const friendly = new URLSearchParams(String(config.data ?? '')).get('req_friendly_name') ?? '';
      if (friendly === 'PageSearchPaginatedResultsQuery') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              serpResponse: {
                results: {
                  edges: [{ relay_rendering_strategy: { view_model: { profile: { id: '6100', name: 'ViewModel Page' } } } }],
                  page_info: { has_next_page: false },
                },
              },
            },
          }),
          config,
        };
      }
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: {} }), config };
    });

    const searched = await searchPages(ctx, 'viewmodel');
    expect(searched.items.map((p) => p.id)).toEqual(['6100']);
    const emptyReactivate = await reactivatePage(ctx, '6100');
    expect(emptyReactivate.success).toBe(false);
  });

  it('guards malformed ServerRedirect, HTTP >=400 or empty changePageName, expectedActorId precedence, CTA phone/whitespace, and empty inviteAdmin', async () => {
    let nameStatus = 200;
    let namePayload: unknown = {};
    const { ctx, captured, session, profile } = await createPagesTestContext(async (config) => {
      const body = String(config.data ?? '');
      if (config.url?.includes(profile.paths.accountNameChange)) {
        return {
          status: nameStatus,
          statusText: nameStatus >= 400 ? 'Error' : 'OK',
          headers: new AxiosHeaders(),
          data: `for (;;);${JSON.stringify(namePayload)}`,
          config,
        };
      }
      const friendly = new URLSearchParams(body).get('req_friendly_name') ?? '';
      if (friendly === 'PageAdminReauthPasswordStepQuery') {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { viewer: { is_fwa_user: true } } }), config };
      }
      if (friendly === 'PageCoreAppAdminInviteMutation') {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { profile_plus_core_admin_invite: {} } }), config };
      }
      if (friendly === 'PageAcceptOrDeclineAdminInviteMutation') {
        return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { accept_or_decline_profile_plus_admin_invite: { success: true } } }), config };
      }
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { ok: true } }), config };
    });

    nameStatus = 200;
    namePayload = { jsmods: { require: [['ServerRedirect', null, null, ['http://[::1']]] } };
    await expect(changePageName(ctx, { newName: 'Empty Bad URL' })).resolves.toMatchObject({ success: false });

    nameStatus = 500;
    namePayload = {};
    const err500 = await changePageName(ctx, { newName: 'Err500' }, { expectedActorId: '1000333444' });
    expect(err500.success).toBe(false);

    nameStatus = 200;
    namePayload = {};
    expect((await changePageName(ctx, { newName: 'Empty200' })).success).toBe(false);

    await setPageCustomCta(ctx, { pageId: '5501', ctaType: 'CALL', destinationValue: '+15551234' });
    await setPageCustomCta(ctx, { pageId: '5501', ctaType: 'WATCH_NOW', destinationValue: '   ' });
    const ctaCalls = captured.filter((c) => c.friendlyName === 'PageSetCustomCallToActionMutation');
    expect((ctaCalls[0]?.variables['input'] as Record<string, unknown> | undefined)?.['phone_number']).toBe('tel:+15551234');
    expect((ctaCalls[1]?.variables['input'] as Record<string, unknown> | undefined)?.['web_uri']).toBeUndefined();

    const emptyInvite = await inviteAdmin(ctx, { pageId: '5001', targetUserId: '7001', password: 'pw' });
    expect(emptyInvite.invited).toBe(false);

    vi.spyOn(session, 'getActiveActorId').mockReturnValueOnce('999999');
    await respondAdminInvite(ctx, { inviteId: 'inv_2', accept: true }, { actorId: '1000333444' });
    await respondAdminInvite(ctx, { inviteId: 'inv_3', accept: true }, { expectedActorId: '1000333444', actorId: '111222' });
    const respCalls = captured.filter((c) => c.friendlyName === 'PageAcceptOrDeclineAdminInviteMutation');
    expect((respCalls[0]?.variables['input'] as Record<string, unknown> | undefined)?.['actor_id']).toBe('1000333444');
    expect((respCalls[1]?.variables['input'] as Record<string, unknown> | undefined)?.['actor_id']).toBe('1000333444');
  });
});
