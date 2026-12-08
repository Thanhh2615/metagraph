import { describe, expect, it, vi } from 'vitest';
import {
  type account,
  AccountApi,
  AuthApi,
  business,
  BusinessApi,
  CommentApi,
  createApiModules,
  createMetaGraph,
  DEFAULT_WIRE_PROFILE,
  FriendApi,
  GroupApi,
  LivestreamApi,
  mergeWireProfile,
  MetaGraph,
  MetaGraphError,
  PageApi,
  PostApi,
  ReactionApi,
  RecoveryApi,
  SettingApi,
  ShareApi,
  StoryApi,
  UploadApi,
  UtilsApi,
  type ApiModules,
  type DomainCallOptions,
  type DomainContext,
  type ExecutionResult,
  type GraphExecutor,
  type HttpTransport,
  type PageCookie,
  type PageDriver,
  type SessionStore,
} from '../../src/index.js';

type AssertEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type OmitContext<F> = F extends (ctx: DomainContext, ...rest: infer R) => unknown ? R : never;

const _BULK_ROUTE_PARITY_CHECKS: readonly [
  AssertEqual<Parameters<AccountApi['scanInfoSection']>, OmitContext<typeof account.getProfileAboutSection>>,
  AssertEqual<ReturnType<AccountApi['scanInfoSection']>, ReturnType<typeof account.getProfileAboutSection>>,
  AssertEqual<Parameters<AccountApi['scanProfileInfoSections']>, OmitContext<typeof account.getProfileInfoSections>>,
  AssertEqual<ReturnType<AccountApi['scanProfileInfoSections']>, ReturnType<typeof account.getProfileInfoSections>>,
  AssertEqual<Parameters<AccountApi['scanProfileOverview']>, OmitContext<typeof account.getProfileOverview>>,
  AssertEqual<ReturnType<AccountApi['scanProfileOverview']>, ReturnType<typeof account.getProfileOverview>>,
  AssertEqual<Parameters<AccountApi['scanBirthday']>, OmitContext<typeof account.getProfileBirthday>>,
  AssertEqual<ReturnType<AccountApi['scanBirthday']>, ReturnType<typeof account.getProfileBirthday>>,
] = [true, true, true, true, true, true, true, true];

const EXPECTED_API_METHODS: Readonly<Record<keyof ApiModules, readonly string[]>> = {
  auth: [
    'startLogin', 'loginWithCookies', 'loginWithCredentials', 'isLoggedIn', 'checkLiveUid',
    'checkLiveUids', 'verifyScrapingWarning', 'detectCheckpointFromUrl', 'inspectPageCheckpoint',
    'resolvePageUrl', 'readErrorContext', 'generate2faCode', 'get2faCode', 'normalize2faSecret',
    'parseCookieString', 'formatCookieHeader', 'getPageCookieString', 'applyCookiesToPage',
    'resolveDefaultCookieDomain',
  ],
  account: [
    'getCurrentUserId', 'scanProfileHeader', 'getInfoHoverCard', 'scanInfoSection',
    'scanProfileInfoSections', 'scanProfileOverview', 'scanBirthday', 'getFriendCount',
    'scanCreateDate', 'scanProfileByKeyword', 'scanProfileFollowers', 'scanProfileFollowing',
    'scanProfileFriends', 'scanProfileImages', 'scanOwnedPages', 'scanAccountFriends',
    'validateName', 'changeName', 'changeBio', 'changeAvatar', 'changeCover', 'changeGender',
    'changeWebsite', 'changeAddress', 'lockProfile', 'switchProfile', 'reauthenticatePassword',
    'getAuthChallengeOptions', 'verifyAuthChallenge', 'isSecurityChangeBlocked', 'changePassword',
    'getDeviceSessions', 'logoutDevices', 'logoutAllDevices', 'change2fa', 'changePrivacyToggle',
    'changePrivacy', 'changePostPrivacy', 'getEmailsAndPhones', 'removeContact', 'removeUnusedEmails',
  ],
  setting: ['searchProfileHubs', 'changeJob', 'changeEducation', 'changeLanguage'],
  upload: [
    'readSafeMediaFile', 'uploadImage', 'uploadImages', 'uploadCheckpointImage', 'uploadVideo',
    'startVideoUpload', 'transferVideoBytes', 'receiveVideoUpload', 'checkCopyright',
    'downloadMedia', 'resolveRedirectUrl', 'isMediaUrlExpired',
  ],
  post: [
    'postToPersonal', 'postToGroup', 'postBusiness', 'postStory', 'updateStoryPrivacy',
    'getMarketplaceId', 'postMarket', 'crossPostMarket', 'postReel', 'postBusinessReel',
    'getReelInfo', 'scanFeed', 'scanNewsFeed', 'scanProfilePosts', 'scanGroupPosts',
    'scanPostsByKeyword', 'scanVideosByKeyword', 'scanProfilePostsByKeyword', 'scanReels',
    'scanProfileReels', 'scanProfileImages', 'scanMarketByKeyword', 'scanActivityPosts',
    'getPostInfo', 'getPostsInfo', 'editPostDate', 'deletePosts', 'editPostPrivacy',
    'deleteAllAccountPosts', 'scanMarketInfo', 'markMarketListingsSeen', 'setMarketLocation',
    'scanLocationSuggestions', 'searchTagSuggestion', 'getComposerPresets', 'getLinkPreview',
    'getHighlightGroupInfo', 'setLocale',
  ],
  comment: [
    'scanComments', 'commentPost', 'replyComment', 'commentPostAnonymous',
    'commentLivestream', 'pinCommentLivestream', 'commentVideo',
  ],
  reaction: ['reactPost', 'reactComment', 'reactReel', 'scanReactions'],
  share: ['shareWall', 'shareGroup', 'shareStory', 'scanShares', 'scrapeShareLink'],
  story: ['postStory', 'replyStory', 'reactStory', 'increaseStoryView', 'updateStoryPrivacy'],
  friend: [
    'scanFriends', 'scanFriendsByName', 'scanPendingRequests', 'scanFriendSuggestions',
    'scanBirthdaysToday', 'addFriend', 'acceptFriendRequest', 'unfriend', 'unfollowFriend',
    'sendBirthdayWish',
  ],
  group: [
    'validateGroupId', 'normalizeGroupId', 'parseGroupFeedPage', 'getGroupBasicInfo',
    'getGroupAboutInfo', 'scanGroupInfo', 'getGroupDiscussionContext', 'scanGroupMembers',
    'scanJoinedGroups', 'scanGroupsByProfile', 'scanManagedGroups', 'scanPendingGroups',
    'scanGroupsByKeyword', 'scanGroupsByLocation', 'scanGroupSuggestions', 'joinGroup',
    'leaveGroup', 'leavePendingGroup', 'scanJoinQuestions', 'answerJoinQuestions',
    'inviteFriendsToGroup', 'createGroup', 'updateGroupSettings', 'scanGroupPosts',
    'scanGroupNewsFeed', 'scanGroupPostsByKeyword', 'schedulePostGroup', 'scanPendingPosts',
    'acceptPendingPosts', 'acceptPendingPost', 'removePendingPosts', 'approvePostByAuthor',
    'approveParticipant', 'declineParticipant', 'approveAllParticipants', 'shareAdminRights',
    'shareModeratorRights', 'acceptAdminRights',
  ],
  page: [
    'scanManagedPages', 'scanSwitcherPages', 'scanPagesByKeyword', 'scanPageVideos',
    'scanPageAds', 'scanDeactivatedPages', 'searchCategories', 'getBasicPageInfo',
    'scanPageAbout', 'scanPageIntro', 'getPageTransparency', 'getBusinessInsight',
    'getDashboardInsights', 'createPage', 'deletePage', 'reactivatePage', 'changePageName',
    'changePageCategory', 'changePageAddress', 'changePagePhone', 'changePageEmail',
    'setRestrictedCountries', 'setCustomCta', 'updatePageSetting', 'removeCoverPhoto',
    'deletePhoto', 'likePage', 'followPage', 'inviteFriendsToLikePage',
    'invitePostLikersToLikePage', 'switchToPage', 'getAdminPermissions', 'listAdminInvites',
    'inviteAdminPage', 'respondAdminInvite', 'removeAdminPage',
  ],
  business: [
    'getToken', 'invalidateToken', 'summarizeQuality', 'getBusinesses', 'getBusinessDetail',
    'getBusinessInfo', 'getAccountQuality', 'loadBusinessOverview', 'getUserPagePermissions',
    'getOwnedPages', 'getDisabledPages', 'addPageToBusiness', 'addPagesToBusiness',
    'removePageFromBusiness', 'removePagesFromBusiness', 'addPageToAgency', 'createAssetGroup',
    'addPagesToAssetGroup', 'createAssetGroupWithPages', 'addPageAdmin', 'activatePage',
    'renameBusiness', 'addBackupAdmin', 'createBusiness', 'acceptBusinessInvitation',
  ],
  recovery: ['detectFlow', 'extractStepToken', 'startAccountUnlock', 'startIdentityVerification'],
  livestream: [
    'createLivestream', 'readyLivestream', 'checkLiveStatus', 'editTitle', 'editMetadata',
    'attachFeaturedLink', 'endLivestream', 'increaseLiveViews', 'startRtmpStream',
    'stopRtmpStream', 'startLivestream',
  ],
  utils: [
    'getCurrentUserId', 'changeLanguage', 'switchProfile', 'getRouteTokens', 'getRouteLink',
    'encodeAppCollectionToken', 'encodeAppSectionToken', 'getCollectionToken', 'getPostIdFromUrl',
    'resolveEntityIdFromUrl', 'resolveRedirectUrl', 'downloadFromUrl', 'scrapeShareLink',
    'spinText', 'formatCommentMessage',
  ],
};

function makeResult<T>(operationKey: string, data: T, mergedData: Record<string, unknown> = {}): ExecutionResult<T> {
  return {
    operationKey,
    docId: '1000000000000001',
    transport: 'http',
    data,
    raw: { frames: [], mergedData, errors: [] },
    healed: false,
  };
}

function createMockDomainContext(
  executeImpl?: (
    operationKey: string,
    variables?: Readonly<Record<string, unknown>>,
    options?: Readonly<Record<string, unknown>>,
  ) => Promise<ExecutionResult<unknown>>,
  requestRawImpl?: HttpTransport['requestRaw'],
) {
  const execute = vi.fn(
    executeImpl ?? (async (operationKey: string) => makeResult(operationKey, {})),
  );
  const requestRaw = vi.fn(
    requestRawImpl ??
      (async () => ({
        status: 200,
        headers: {},
        body: '',
        finalUrl: 'https://web.example.invalid/',
      })),
  );
  const session = {
    getActiveActorId: vi.fn(() => '10001'),
    setActorId: vi.fn(),
    ensureContext: vi.fn(async () => ({
      channel: 'web' as const,
      anonymous: false,
      userId: '10001',
      activeActorId: '10001',
      cookieHeader: `${DEFAULT_WIRE_PROFILE.cookies.userId}=10001`,
      tokens: {
        csrfToken: 'tok-csrf',
        lsdToken: 'tok-lsd',
        jazoest: '2123',
        reqSeq: 1,
        rev: '100',
        spinR: '100',
        spinB: 'trunk',
        spinT: '1700000000',
        hasteSession: 'hs',
        hsi: '1',
        dyn: '',
        csr: '',
      },
      fetchedAt: Date.now(),
    })),
  } as unknown as SessionStore;

  const ctx: DomainContext = {
    executor: { execute } as unknown as GraphExecutor,
    http: { requestRaw } as unknown as HttpTransport,
    session,
    profile: DEFAULT_WIRE_PROFILE,
  };
  return { ctx, execute, requestRaw, session };
}

function listPrototypeMethods(instance: object): string[] {
  const proto = Object.getPrototypeOf(instance) as object;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => {
      if (name === 'constructor') return false;
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      return !(descriptor?.get !== undefined && descriptor.value === undefined);
    })
    .sort();
}

describe('MetaGraph top-level OOP API facade (direct DomainContext binding)', () => {
  it('exposes MetaGraph, createMetaGraph, domainContext, all 16 *Api classes, no domains middleman, and destructurable execute', async () => {
    const cookieHeader = `${DEFAULT_WIRE_PROFILE.cookies.userId}=10001; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`;
    const viaStatic = await MetaGraph.create({ session: { cookies: cookieHeader } });
    const viaFactory = await createMetaGraph({ session: { cookies: cookieHeader } });
    const viaCtor = new MetaGraph({
      profile: viaStatic.profile,
      registry: viaStatic.registry,
      session: viaStatic.session,
      httpTransport: viaStatic.httpTransport,
      executor: viaStatic.executor,
      domainContext: viaStatic.domainContext,
    });

    for (const client of [viaStatic, viaFactory, viaCtor]) {
      expect(client).toBeInstanceOf(MetaGraph);
      expect(client.profile).toBeDefined();
      expect(client.registry).toBeDefined();
      expect(client.session).toBeDefined();
      expect(client.httpTransport).toBeDefined();
      expect(client.executor).toBeDefined();
      expect(client.domainContext).toBeDefined();
      expect('domains' in client).toBe(false);

      expect(client.auth).toBeInstanceOf(AuthApi);
      expect(client.account).toBeInstanceOf(AccountApi);
      expect(client.setting).toBeInstanceOf(SettingApi);
      expect(client.upload).toBeInstanceOf(UploadApi);
      expect(client.post).toBeInstanceOf(PostApi);
      expect(client.comment).toBeInstanceOf(CommentApi);
      expect(client.reaction).toBeInstanceOf(ReactionApi);
      expect(client.share).toBeInstanceOf(ShareApi);
      expect(client.story).toBeInstanceOf(StoryApi);
      expect(client.group).toBeInstanceOf(GroupApi);
      expect(client.page).toBeInstanceOf(PageApi);
      expect(client.friend).toBeInstanceOf(FriendApi);
      expect(client.business).toBeInstanceOf(BusinessApi);
      expect(client.recovery).toBeInstanceOf(RecoveryApi);
      expect(client.livestream).toBeInstanceOf(LivestreamApi);
      expect(client.utils).toBeInstanceOf(UtilsApi);
    }

    const spy = vi.spyOn(viaStatic.executor, 'execute').mockResolvedValueOnce(
      makeResult('account.viewerProfile', { ok: true }),
    );
    const { execute } = viaStatic;
    const result = await execute('account.viewerProfile', { userID: '10001' });
    expect(result.data).toEqual({ ok: true });
    expect(spy).toHaveBeenCalledWith('account.viewerProfile', { userID: '10001' }, undefined);
  });

  it('preserves the exact 274-method prototype surface and #private encapsulation across all 16 *Api classes', () => {
    const { ctx } = createMockDomainContext();
    const api = createApiModules(ctx);
    let totalMethods = 0;

    for (const key of Object.keys(EXPECTED_API_METHODS) as Array<keyof ApiModules>) {
      const instance = api[key];
      expect(Object.keys(instance)).toEqual([]);
      expect(JSON.stringify(instance)).toBe('{}');
      const actual = listPrototypeMethods(instance);
      const expected = [...EXPECTED_API_METHODS[key]].sort();
      expect(actual).toEqual(expected);
      totalMethods += actual.length;
    }

    expect(totalMethods).toBe(274);
    expect(api.business.tokenStore).toBeInstanceOf(business.BusinessTokenStore);
    expect(api.business.graph).toBeInstanceOf(business.BusinessGraphClient);
    expect(_BULK_ROUTE_PARITY_CHECKS.every(Boolean)).toBe(true);
  });

  it('routes direct calls across all 16 *Api modules to their underlying domain operations', async () => {
    const { ctx, execute, requestRaw } = createMockDomainContext(
      async (operationKey) => {
        switch (operationKey) {
          case 'account.viewerProfile':
            return makeResult(operationKey, { id: '10001', name: 'Demo User' });
          case 'account.updateLanguageLocale':
            return makeResult(operationKey, { success: true }, { updateLanguageLocale: { success: true } });
          case 'posts.createPersonal':
            return makeResult(operationKey, { story_create: { story_id: 'post-99' } }, { story_create: { story_id: 'post-99' } });
          case 'posts.createStory':
            return makeResult(operationKey, { story_create: { story_id: 'story-77' } }, { story_create: { story_id: 'story-77' } });
          case 'comments.create':
            return makeResult(operationKey, { comment_create: { feedback_comment_edge: { node: { id: 'c-1' } } } }, { comment_create: { feedback_comment_edge: { node: { id: 'c-1' } } } });
          case 'interactions.reactFeedback':
            return makeResult(operationKey, { feedback_react: { feedback: { id: 'fb-1' } } });
          case 'interactions.shareWall':
            return makeResult(operationKey, { story_create: { story_id: 'sh-1' } }, { story_create: { story_id: 'sh-1' } });
          case 'interactions.changeStoryPrivacy':
            return makeResult(operationKey, { ok: true }, { ok: true });
          case 'groups.getBasicInfo':
            return makeResult(operationKey, { group: { id: '555001', name: 'G' } }, { group: { id: '555001', name: 'G' } });
          case 'pages.listManaged':
            return makeResult(operationKey, { viewer: { pages: { nodes: [] } } });
          case 'friends.sendRequest': {
            const payload = { friend_request_send: { friend_requestees: [{ id: '10002', friendship_status: 'OUTGOING_REQUEST' }] } };
            return makeResult(operationKey, payload, payload);
          }
          case 'livestream.create':
            return makeResult(operationKey, {
              video: { id: 'live-1', input_streams: { nodes: [{ rtmp_ingest_url: 'rtmps://live.example.invalid/app/k' }] } },
            });
          default:
            return makeResult(operationKey, { ok: true }, { ok: true });
        }
      },
      async (opts) => {
        if (opts.url === 'https://short.example.invalid/fail-head' && opts.method === 'HEAD') {
          throw new Error('HEAD blocked');
        }
        return {
          status: 200,
          headers: {},
          body: '',
          finalUrl: opts.url === 'https://short.example.invalid/fail-head'
            ? 'https://dest.example.invalid/resolved'
            : opts.url,
        };
      },
    );

    const api = createApiModules(ctx);

    await api.auth.verifyScrapingWarning();
    expect(api.auth.generate2faCode('JBSWY3DPEHPK3PXP', { timestampMs: 59_000 }).code).toMatch(/^\d{6}$/);
    expect((await api.account.scanProfileHeader('10001')).name).toBe('Demo User');
    expect(await api.setting.changeLanguage('en_US')).toBe(true);
    expect(await api.utils.changeLanguage('en_US')).toBe(true);
    expect((await api.post.setLocale('en_US')).operationKey).toBe('misc.setLocale');

    expect((await api.post.postToPersonal({ message: 'hi' })).postId).toBe('post-99');
    expect((await api.story.postStory({ message: 'story' })).postId).toBe('story-77');
    await expect(api.post.updateStoryPrivacy({ audienceMode: 'PUBLIC' })).resolves.toBeUndefined();
    const storyPrivacy = await api.story.updateStoryPrivacy({ audienceMode: 'PUBLIC' });
    expect(storyPrivacy.clientMutationId).toBeTruthy();

    await api.comment.commentPost({ postId: '10001', message: 'hello' });
    await api.reaction.reactPost({ targetId: '10001', reaction: 'like' });
    await api.share.shareWall({ postId: '10001', message: 'sharing' });
    expect((await api.group.getGroupBasicInfo('555001'))['id']).toBe('555001');
    expect(await api.page.scanManagedPages()).toEqual([]);
    expect((await api.friend.addFriend('10002')).succeeded).toBe(true);
    expect(api.business.summarizeQuality({ status: 'ACTIVE' }, 1_700_000_000_000, '991').status).toBe('active');
    api.business.invalidateToken('business', '991');
    expect(api.recovery.detectFlow('https://web.example.invalid/checkpoint/locked').flow).toBe('account_lock');
    expect((await api.livestream.createLivestream({ title: 'Live' })).videoId).toBe('live-1');

    // Distinct redirect helpers: UploadApi falls back to GET; UtilsApi stays HEAD-only.
    expect(await api.upload.resolveRedirectUrl('https://short.example.invalid/fail-head')).toBe(
      'https://dest.example.invalid/resolved',
    );
    await expect(api.utils.resolveRedirectUrl('https://short.example.invalid/fail-head')).rejects.toThrow('HEAD blocked');
    expect(requestRaw).toHaveBeenCalled();

    expect(api.utils.spinText('{a|a}')).toBe('a');
    await expect(api.utils.formatCommentMessage('hello')).resolves.toEqual({
      text: 'hello',
      ranges: [],
      hasUrl: false,
    });

    const ops = execute.mock.calls.map((call) => call[0]);
    expect(ops).toContain('auth.clearScrapingWarning');
    expect(ops).toContain('account.viewerProfile');
    expect(ops).toContain('account.updateLanguageLocale');
    expect(ops).toContain('misc.setLocale');
    expect(ops).toContain('posts.createPersonal');
    expect(ops).toContain('posts.createStory');
    expect(ops).toContain('posts.setStoryAudienceMode');
    expect(ops).toContain('interactions.changeStoryPrivacy');
    expect(ops).toContain('comments.create');
    expect(ops).toContain('interactions.reactFeedback');
    expect(ops).toContain('interactions.shareWall');
    expect(ops).toContain('groups.getBasicInfo');
    expect(ops).toContain('pages.listManaged');
    expect(ops).toContain('friends.sendRequest');
    expect(ops).toContain('livestream.create');
  });

  it('propagates custom WireProfile through client.auth.*, supports omitted optional args, and propagates sync/async errors', async () => {
    let storedCookies: readonly PageCookie[] = [];
    const customPage: PageDriver = {
      url: () => 'https://custom.example.test/home',
      evaluate: async <T>() => true as T,
      cookies: async () => storedCookies,
      setCookies: async (cookies) => {
        storedCookies = cookies;
      },
      isVisible: async () => true,
    };

    const customClient = await MetaGraph.create({
      wireProfile: {
        origins: { web: 'https://custom.example.test' },
        cookies: { userId: 'custom_uid' },
      },
      drivers: { page: customPage },
    });

    expect(customClient.auth.resolveDefaultCookieDomain()).toBe('.example.test');
    const parsed = customClient.auth.parseCookieString({ cookieString: 'custom_uid=42' });
    expect(parsed[0]?.domain).toBe('.example.test');
    await customClient.auth.applyCookiesToPage(customPage, 'custom_uid=42');
    expect(storedCookies[0]?.domain).toBe('.example.test');
    expect(await customClient.auth.isLoggedIn(customPage)).toBe(true);

    const otherProfile = mergeWireProfile({ cookies: { userId: 'other_uid' } });
    expect(await customClient.auth.isLoggedIn(customPage, { profile: otherProfile })).toBe(false);
    expect(customClient.auth.resolveDefaultCookieDomain(otherProfile)).toBe('.example.invalid');
    expect(customClient.auth.detectCheckpointFromUrl('https://web.example.invalid/checkpoint/').category).toBe('unknown_checkpoint');
    expect(customClient.group.validateGroupId('tech.group_01')).toBe('tech.group_01');
    expect(customClient.upload.isMediaUrlExpired('https://cdn.example.invalid/a.jpg')).toBe(false);
    expect(() => customClient.group.validateGroupId('invalid group!')).toThrow(MetaGraphError);

    const rateErr = new MetaGraphError({ category: 'rate_limit', message: 'slow down', retryable: true });
    vi.spyOn(customClient.executor, 'execute').mockRejectedValueOnce(rateErr).mockRejectedValueOnce(rateErr);
    await expect(customClient.post.postToPersonal({ message: 'hi' })).rejects.toBe(rateErr);
    await expect(customClient.execute('posts.createPersonal', {})).rejects.toBe(rateErr);
  });

  it('hardens AccountApi.logoutAllDevices against logoutAll overrides, prototype inheritance, and non-object inputs', async () => {
    const { ctx, execute } = createMockDomainContext(async (operationKey) => {
      if (operationKey === 'account.listDevices') {
        return makeResult(operationKey, [{ id: 'sess-1' }]);
      }
      return makeResult(operationKey, { ok: true }, { fxcal_settings_logout_session: { ok: true } });
    });
    const api = new AccountApi(ctx);

    await Reflect.apply(api.logoutAllDevices, api, [{ logoutAll: false, timeoutMs: 1200 }]);
    const firstLogout = [...execute.mock.calls].reverse().find((call) => call[0] === 'account.logoutDevices');
    expect(firstLogout?.[1]).toMatchObject({
      input: { mutate_params: { logout_all: true, session_ids: ['sess-1'] } },
    });
    expect(firstLogout?.[2]).toMatchObject({ timeoutMs: 1200 });

    const protoBase = { expectedActorId: '99999', actorId: '88888' };
    const protoInherited: DomainCallOptions = Object.assign(
      Object.create(protoBase) as DomainCallOptions,
      {},
    );
    await api.logoutAllDevices(protoInherited);
    const secondLogout = [...execute.mock.calls].reverse().find((call) => call[0] === 'account.logoutDevices');
    expect(secondLogout?.[1]).toMatchObject({
      input: { actor_id: '88888', mutate_params: { logout_all: true } },
    });
    expect(secondLogout?.[2]).toMatchObject({ expectedActorId: '99999' });

    await Reflect.apply(api.logoutAllDevices, api, [null]);
    await Reflect.apply(api.logoutAllDevices, api, ['abc']);
    const lastLogout = [...execute.mock.calls].reverse().find((call) => call[0] === 'account.logoutDevices');
    expect(lastLogout?.[1]).toMatchObject({
      input: { mutate_params: { logout_all: true } },
    });
  });
});
