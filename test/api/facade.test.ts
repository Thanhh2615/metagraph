import { describe, expect, it, vi } from 'vitest';
import {
  AccountApi,
  AuthApi,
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
  type AccountDomain,
  type ApiModules,
  type DomainCallOptions,
  type DomainModules,
  type PageCookie,
  type PageDriver,
} from '../../src/index.js';

type AssertEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const _BULK_ROUTE_PARITY_CHECKS: readonly [
  AssertEqual<Parameters<AccountApi['scanInfoSection']>, Parameters<AccountDomain['getProfileAboutSection']>>,
  AssertEqual<ReturnType<AccountApi['scanInfoSection']>, ReturnType<AccountDomain['getProfileAboutSection']>>,
  AssertEqual<Parameters<AccountApi['scanProfileInfoSections']>, Parameters<AccountDomain['getProfileInfoSections']>>,
  AssertEqual<ReturnType<AccountApi['scanProfileInfoSections']>, ReturnType<AccountDomain['getProfileInfoSections']>>,
  AssertEqual<Parameters<AccountApi['scanProfileOverview']>, Parameters<AccountDomain['getProfileOverview']>>,
  AssertEqual<ReturnType<AccountApi['scanProfileOverview']>, ReturnType<AccountDomain['getProfileOverview']>>,
  AssertEqual<Parameters<AccountApi['scanBirthday']>, Parameters<AccountDomain['getProfileBirthday']>>,
  AssertEqual<ReturnType<AccountApi['scanBirthday']>, ReturnType<AccountDomain['getProfileBirthday']>>,
] = [true, true, true, true, true, true, true, true];

type AnyFn = (...args: unknown[]) => unknown;
type StubMap = Record<string, ReturnType<typeof vi.fn>>;

interface DelegationCase {
  readonly apiKey: keyof ApiModules;
  readonly apiMethod: string;
  readonly domainKey: keyof DomainModules;
  readonly domainMethod: string;
  readonly args: readonly unknown[];
  readonly returnsVoid?: true;
}

function createDomainStubProxy(extraProps: Record<string, unknown> = {}): {
  readonly stubs: StubMap;
  readonly proxy: Record<string, unknown>;
} {
  const stubs: StubMap = {};
  const proxy = new Proxy<Record<string, unknown>>(
    { ...extraProps },
    {
      get(target, prop) {
        if (typeof prop !== 'string') return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) {
          return target[prop];
        }
        let stub = stubs[prop];
        if (stub === undefined) {
          stub = vi.fn();
          stubs[prop] = stub;
        }
        return stub;
      },
    },
  );
  return { stubs, proxy };
}

function createMockDomains(): {
  readonly domains: DomainModules;
  readonly stubsByDomain: Record<keyof DomainModules, StubMap>;
  readonly tokenStoreSentinel: object;
  readonly graphSentinel: object;
} {
  const tokenStoreSentinel = { kind: 'tokenStore' };
  const graphSentinel = { kind: 'businessGraph' };
  const domainKeys: readonly (keyof DomainModules)[] = [
    'auth',
    'account',
    'media',
    'posts',
    'comments',
    'interactions',
    'groups',
    'pages',
    'friends',
    'business',
    'recovery',
    'livestream',
  ];
  const proxies: Record<string, unknown> = {};
  const stubsByDomain: Record<string, StubMap> = {};
  for (const key of domainKeys) {
    const extra = key === 'business' ? { tokenStore: tokenStoreSentinel, graph: graphSentinel } : {};
    const created = createDomainStubProxy(extra);
    proxies[key] = created.proxy;
    stubsByDomain[key] = created.stubs;
  }
  return {
    domains: proxies as unknown as DomainModules,
    stubsByDomain: stubsByDomain as Record<keyof DomainModules, StubMap>,
    tokenStoreSentinel,
    graphSentinel,
  };
}

const DELEGATION_CASES: readonly DelegationCase[] = [
  // AuthApi (19)
  { apiKey: 'auth', apiMethod: 'startLogin', domainKey: 'auth', domainMethod: 'startLogin', args: [{ username: 'u' }] },
  { apiKey: 'auth', apiMethod: 'loginWithCookies', domainKey: 'auth', domainMethod: 'loginWithCookies', args: [{ cookies: 'c=1' }] },
  { apiKey: 'auth', apiMethod: 'loginWithCredentials', domainKey: 'auth', domainMethod: 'loginWithCredentials', args: [{ username: 'u' }] },
  { apiKey: 'auth', apiMethod: 'isLoggedIn', domainKey: 'auth', domainMethod: 'isSessionAuthenticated', args: [{ cookies: async () => [] }, { userId: '1' }] },
  { apiKey: 'auth', apiMethod: 'checkLiveUid', domainKey: 'auth', domainMethod: 'checkLiveUid', args: ['10001', { timeoutMs: 500 }] },
  { apiKey: 'auth', apiMethod: 'checkLiveUids', domainKey: 'auth', domainMethod: 'checkLiveUids', args: [['10001', '10002'], { timeoutMs: 500 }] },
  { apiKey: 'auth', apiMethod: 'verifyScrapingWarning', domainKey: 'auth', domainMethod: 'verifyScrapingWarning', args: [{ actorId: '1' }] },
  { apiKey: 'auth', apiMethod: 'detectCheckpointFromUrl', domainKey: 'auth', domainMethod: 'detectCheckpointFromUrl', args: ['https://web.example.invalid/cp', []] },
  { apiKey: 'auth', apiMethod: 'inspectPageCheckpoint', domainKey: 'auth', domainMethod: 'inspectPageCheckpoint', args: [{ evaluate: async () => '' }, []] },
  { apiKey: 'auth', apiMethod: 'resolvePageUrl', domainKey: 'auth', domainMethod: 'resolvePageUrl', args: [{ evaluate: async () => '' }] },
  { apiKey: 'auth', apiMethod: 'readErrorContext', domainKey: 'auth', domainMethod: 'readDetailErrorContext', args: [new Error('fail')] },
  { apiKey: 'auth', apiMethod: 'generate2faCode', domainKey: 'auth', domainMethod: 'generateTwoFactorCode', args: ['SECRET', { timestampMs: 1000 }] },
  { apiKey: 'auth', apiMethod: 'get2faCode', domainKey: 'auth', domainMethod: 'getTwoFactorCode', args: ['SECRET', { digits: 6 }] },
  { apiKey: 'auth', apiMethod: 'normalize2faSecret', domainKey: 'auth', domainMethod: 'normalizeTwoFactorSecret', args: ['ABCD EFGH'] },
  { apiKey: 'auth', apiMethod: 'parseCookieString', domainKey: 'auth', domainMethod: 'parseCookieString', args: [{ cookieString: 'a=1' }, DEFAULT_WIRE_PROFILE] },
  { apiKey: 'auth', apiMethod: 'formatCookieHeader', domainKey: 'auth', domainMethod: 'formatCookieHeader', args: [[{ name: 'a', value: '1' }], '.example.invalid'] },
  { apiKey: 'auth', apiMethod: 'getPageCookieString', domainKey: 'auth', domainMethod: 'getPageCookieString', args: [{ cookies: async () => [] }] },
  { apiKey: 'auth', apiMethod: 'applyCookiesToPage', domainKey: 'auth', domainMethod: 'applyCookiesToPage', args: [{ cookies: async () => [] }, 'a=1', { domain: '.example.invalid' }] },
  { apiKey: 'auth', apiMethod: 'resolveDefaultCookieDomain', domainKey: 'auth', domainMethod: 'resolveDefaultCookieDomain', args: [DEFAULT_WIRE_PROFILE] },

  // AccountApi (40 direct)
  { apiKey: 'account', apiMethod: 'getCurrentUserId', domainKey: 'account', domainMethod: 'resolveActorId', args: [{ actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'scanProfileHeader', domainKey: 'account', domainMethod: 'getProfileHeader', args: ['10001', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'getInfoHoverCard', domainKey: 'account', domainMethod: 'getProfileHovercard', args: ['10001', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'scanInfoSection', domainKey: 'account', domainMethod: 'getProfileAboutSection', args: ['10001', 'ABOUT_OVERVIEW', { channel: 'business', routingNamespace: 'business_app' }] },
  { apiKey: 'account', apiMethod: 'scanProfileInfoSections', domainKey: 'account', domainMethod: 'getProfileInfoSections', args: ['10001', ['ABOUT_OVERVIEW'], { channel: 'business' }] },
  { apiKey: 'account', apiMethod: 'scanProfileOverview', domainKey: 'account', domainMethod: 'getProfileOverview', args: ['10001', { channel: 'business', includeOverview: true }] },
  { apiKey: 'account', apiMethod: 'scanBirthday', domainKey: 'account', domainMethod: 'getProfileBirthday', args: ['10001', { channel: 'business' }] },
  { apiKey: 'account', apiMethod: 'getFriendCount', domainKey: 'account', domainMethod: 'getProfileFriendCount', args: ['10001', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'scanCreateDate', domainKey: 'account', domainMethod: 'getProfileCreationDate', args: ['20001', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'scanProfileByKeyword', domainKey: 'account', domainMethod: 'searchProfiles', args: ['alice', { maxItems: 10 }] },
  { apiKey: 'account', apiMethod: 'scanProfileFollowers', domainKey: 'account', domainMethod: 'listProfileFollowers', args: ['10001', { maxItems: 10 }] },
  { apiKey: 'account', apiMethod: 'scanProfileFollowing', domainKey: 'account', domainMethod: 'listProfileFollowing', args: ['10001', { maxItems: 10 }] },
  { apiKey: 'account', apiMethod: 'scanProfileFriends', domainKey: 'account', domainMethod: 'listProfileFriends', args: ['10001', 'bob', { maxItems: 10 }] },
  { apiKey: 'account', apiMethod: 'scanProfileImages', domainKey: 'account', domainMethod: 'listProfilePhotos', args: ['10001', { maxItems: 10 }] },
  { apiKey: 'account', apiMethod: 'scanOwnedPages', domainKey: 'account', domainMethod: 'listOwnedPages', args: [{ maxItems: 10 }] },
  { apiKey: 'account', apiMethod: 'scanAccountFriends', domainKey: 'account', domainMethod: 'listAccountFriends', args: ['10001', { maxItems: 10 }] },
  { apiKey: 'account', apiMethod: 'validateName', domainKey: 'account', domainMethod: 'validateProfileName', args: [{ firstName: 'A', lastName: 'B' }, { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'changeName', domainKey: 'account', domainMethod: 'updateProfileName', args: [{ firstName: 'A', lastName: 'B' }, { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'changeBio', domainKey: 'account', domainMethod: 'updateProfileBio', args: ['hello', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'changeAvatar', domainKey: 'account', domainMethod: 'updateProfileAvatar', args: [{ photoId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'changeCover', domainKey: 'account', domainMethod: 'updateProfileCover', args: [{ photoId: 'p2' }, { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'changeGender', domainKey: 'account', domainMethod: 'updateProfileGender', args: ['NEUTRAL', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'changeWebsite', domainKey: 'account', domainMethod: 'updateProfileWebsite', args: ['https://example.invalid', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'changeAddress', domainKey: 'account', domainMethod: 'updateProfileAddress', args: ['city-1', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'lockProfile', domainKey: 'account', domainMethod: 'setProfileLock', args: [true, { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'switchProfile', domainKey: 'account', domainMethod: 'switchActor', args: [{ targetActorId: '20001' }] },
  { apiKey: 'account', apiMethod: 'reauthenticatePassword', domainKey: 'account', domainMethod: 'reauthenticatePassword', args: ['pw', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'getAuthChallengeOptions', domainKey: 'account', domainMethod: 'getTwoStepVerificationOptions', args: ['ctx-enc', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'verifyAuthChallenge', domainKey: 'account', domainMethod: 'verifyTwoStepChallenge', args: [{ context: 'c' }, { twoFactorSecret: 'S' }] },
  { apiKey: 'account', apiMethod: 'isSecurityChangeBlocked', domainKey: 'account', domainMethod: 'isSecurityChangeBlocked', args: [{ actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'changePassword', domainKey: 'account', domainMethod: 'changePassword', args: [{ oldPassword: 'a', newPassword: 'b' }] },
  { apiKey: 'account', apiMethod: 'getDeviceSessions', domainKey: 'account', domainMethod: 'listDeviceSessions', args: [{ actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'logoutDevices', domainKey: 'account', domainMethod: 'logoutDevices', args: [['s1'], { logoutAll: false }] },
  { apiKey: 'account', apiMethod: 'change2fa', domainKey: 'account', domainMethod: 'rotateTwoFactorSecret', args: [{ force: true }] },
  { apiKey: 'account', apiMethod: 'changePrivacyToggle', domainKey: 'account', domainMethod: 'updatePrivacyToggle', args: ['node-1', true, { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'changePrivacy', domainKey: 'account', domainMethod: 'updatePrivacySetting', args: [{ state: 'EVERYONE', type: 'profile', scope: 'all' }] },
  { apiKey: 'account', apiMethod: 'changePostPrivacy', domainKey: 'account', domainMethod: 'updatePostPrivacy', args: ['story-1', 'EVERYONE', { actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'getEmailsAndPhones', domainKey: 'account', domainMethod: 'listContactPoints', args: [{ actorId: '1' }] },
  { apiKey: 'account', apiMethod: 'removeContact', domainKey: 'account', domainMethod: 'deleteContactPoint', args: ['a@example.invalid', { contactPointType: 'EMAIL' }] },
  { apiKey: 'account', apiMethod: 'removeUnusedEmails', domainKey: 'account', domainMethod: 'removeUnusedEmails', args: [{ keepEmail: 'primary@example.invalid' }] },

  // SettingApi (4)
  { apiKey: 'setting', apiMethod: 'searchProfileHubs', domainKey: 'account', domainMethod: 'searchProfileHubs', args: ['WORK_HISTORY', 'acme', { actorId: '1' }] },
  { apiKey: 'setting', apiMethod: 'changeJob', domainKey: 'account', domainMethod: 'updateWorkExperience', args: ['acme', { current: true }] },
  { apiKey: 'setting', apiMethod: 'changeEducation', domainKey: 'account', domainMethod: 'updateEducationExperience', args: ['state univ', { level: 'COLLEGE' }] },
  { apiKey: 'setting', apiMethod: 'changeLanguage', domainKey: 'account', domainMethod: 'updateLanguageLocale', args: ['en_US', { actorId: '1' }] },

  // UploadApi (12)
  { apiKey: 'upload', apiMethod: 'readSafeMediaFile', domainKey: 'media', domainMethod: 'readSafeMediaFile', args: ['/tmp/img.png', { maxBytes: 1024 }] },
  { apiKey: 'upload', apiMethod: 'uploadImage', domainKey: 'media', domainMethod: 'uploadPhoto', args: [{ filePath: '/tmp/a.png' }, { actorId: '1' }] },
  { apiKey: 'upload', apiMethod: 'uploadImages', domainKey: 'media', domainMethod: 'uploadPhotos', args: [[{ filePath: '/tmp/a.png' }], { actorId: '1' }] },
  { apiKey: 'upload', apiMethod: 'uploadCheckpointImage', domainKey: 'media', domainMethod: 'uploadCheckpointMedia', args: [{ filePath: '/tmp/id.png' }, { actorId: '1' }] },
  { apiKey: 'upload', apiMethod: 'uploadVideo', domainKey: 'media', domainMethod: 'uploadVideo', args: [{ filePath: '/tmp/v.mp4' }, { actorId: '1' }] },
  { apiKey: 'upload', apiMethod: 'startVideoUpload', domainKey: 'media', domainMethod: 'startVideoUpload', args: [{ fileSize: 100 }, { actorId: '1' }] },
  { apiKey: 'upload', apiMethod: 'transferVideoBytes', domainKey: 'media', domainMethod: 'transferVideoBytes', args: [{ uploadSessionId: 'u1' }, Buffer.from('ab'), { offset: 0 }, { actorId: '1' }] },
  { apiKey: 'upload', apiMethod: 'receiveVideoUpload', domainKey: 'media', domainMethod: 'receiveVideoUpload', args: [{ uploadSessionId: 'u1' }, 'handle-1', { actorId: '1' }] },
  { apiKey: 'upload', apiMethod: 'checkCopyright', domainKey: 'media', domainMethod: 'checkCopyrightPrecheck', args: ['vid-1', { timeoutMs: 100 }, { actorId: '1' }] },
  { apiKey: 'upload', apiMethod: 'downloadMedia', domainKey: 'media', domainMethod: 'downloadMediaFromUrl', args: ['https://cdn.example.invalid/a.jpg', { maxBytes: 1024 }] },
  { apiKey: 'upload', apiMethod: 'resolveRedirectUrl', domainKey: 'media', domainMethod: 'resolveRedirectUrl', args: ['https://cdn.example.invalid/short', { maxHops: 2 }] },
  { apiKey: 'upload', apiMethod: 'isMediaUrlExpired', domainKey: 'media', domainMethod: 'isMediaUrlExpired', args: ['https://cdn.example.invalid/a.jpg', 1000, 5000] },

  // PostApi (38)
  { apiKey: 'post', apiMethod: 'postToPersonal', domainKey: 'posts', domainMethod: 'publishPersonalPost', args: [{ message: 'hi' }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'postToGroup', domainKey: 'posts', domainMethod: 'publishGroupPost', args: [{ groupId: '123', message: 'hi' }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'postBusiness', domainKey: 'posts', domainMethod: 'publishBusinessPost', args: [{ pageId: '456', message: 'hi' }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'postStory', domainKey: 'posts', domainMethod: 'publishStory', args: [{ photoId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'updateStoryPrivacy', domainKey: 'posts', domainMethod: 'updateStoryPrivacy', args: [{ audienceMode: 'PUBLIC' }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'getMarketplaceId', domainKey: 'posts', domainMethod: 'resolveMarketplaceId', args: [10.5, 20.5, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'postMarket', domainKey: 'posts', domainMethod: 'publishMarketplaceListing', args: [{ title: 'item', price: 10 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'crossPostMarket', domainKey: 'posts', domainMethod: 'crossPostMarketplaceListing', args: ['item-1', ['g1'], { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'postReel', domainKey: 'posts', domainMethod: 'publishReel', args: [{ videoId: 'v1' }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'postBusinessReel', domainKey: 'posts', domainMethod: 'publishBusinessReel', args: [{ videoId: 'v1', pageId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'getReelInfo', domainKey: 'posts', domainMethod: 'getReelInfo', args: ['v1', { pageId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanFeed', domainKey: 'posts', domainMethod: 'listFeed', args: ['news', { maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanNewsFeed', domainKey: 'posts', domainMethod: 'listNewsFeed', args: [{ maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanProfilePosts', domainKey: 'posts', domainMethod: 'listProfilePosts', args: ['10001', { maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanGroupPosts', domainKey: 'posts', domainMethod: 'listGroupPosts', args: ['20001', { maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanPostsByKeyword', domainKey: 'posts', domainMethod: 'searchPosts', args: ['news', { maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanVideosByKeyword', domainKey: 'posts', domainMethod: 'searchVideos', args: ['clips', { maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanProfilePostsByKeyword', domainKey: 'posts', domainMethod: 'searchProfilePosts', args: ['10001', 'news', { maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanReels', domainKey: 'posts', domainMethod: 'listReelsFeed', args: [{ maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanProfileReels', domainKey: 'posts', domainMethod: 'listProfileReels', args: ['10001', { maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanProfileImages', domainKey: 'posts', domainMethod: 'listProfilePhotos', args: ['10001', { maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanMarketByKeyword', domainKey: 'posts', domainMethod: 'searchMarketplace', args: ['desk', { maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanActivityPosts', domainKey: 'posts', domainMethod: 'listActivityPosts', args: [{ maxItems: 5 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'getPostInfo', domainKey: 'posts', domainMethod: 'getPostInfo', args: ['post-1', { actorId: '1' }, { timeoutMs: 100 }] },
  { apiKey: 'post', apiMethod: 'getPostsInfo', domainKey: 'posts', domainMethod: 'getPostsInfoBatch', args: [['post-1'], { delayMs: 0 }, { timeoutMs: 100 }] },
  { apiKey: 'post', apiMethod: 'editPostDate', domainKey: 'posts', domainMethod: 'editPostDate', args: [{ postId: 'p1', timestampSec: 1700000000 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'deletePosts', domainKey: 'posts', domainMethod: 'deletePosts', args: [['p1'], { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'editPostPrivacy', domainKey: 'posts', domainMethod: 'setPostsPrivacy', args: [['p1'], { base_state: 'SELF' }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'deleteAllAccountPosts', domainKey: 'posts', domainMethod: 'deleteAllActivityPosts', args: [{ maxPages: 1 }, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanMarketInfo', domainKey: 'posts', domainMethod: 'getMarketplaceListingInfo', args: ['listing-1', { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'markMarketListingsSeen', domainKey: 'posts', domainMethod: 'markMarketplaceListingsSeen', args: [['listing-1'], { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'setMarketLocation', domainKey: 'posts', domainMethod: 'setMarketplaceLocation', args: [10.5, 20.5, { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'scanLocationSuggestions', domainKey: 'posts', domainMethod: 'searchLocationSuggestions', args: ['hanoi', { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'searchTagSuggestion', domainKey: 'posts', domainMethod: 'searchTagSuggestions', args: ['ali', '10001', { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'getComposerPresets', domainKey: 'posts', domainMethod: 'getComposerPresets', args: [{ actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'getLinkPreview', domainKey: 'posts', domainMethod: 'getLinkPreview', args: ['https://example.invalid', { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'getHighlightGroupInfo', domainKey: 'posts', domainMethod: 'getGroupHighlightMentions', args: ['p1', 'g1', { actorId: '1' }] },
  { apiKey: 'post', apiMethod: 'setLocale', domainKey: 'posts', domainMethod: 'setLocale', args: ['en_US', { actorId: '1' }] },

  // CommentApi (7)
  { apiKey: 'comment', apiMethod: 'scanComments', domainKey: 'comments', domainMethod: 'list', args: [{ feedbackId: 'f1' }, { actorId: '1' }] },
  { apiKey: 'comment', apiMethod: 'commentPost', domainKey: 'comments', domainMethod: 'create', args: [{ feedbackId: 'f1', message: 'hi' }, { actorId: '1' }] },
  { apiKey: 'comment', apiMethod: 'replyComment', domainKey: 'comments', domainMethod: 'reply', args: [{ feedbackId: 'f1', parentCommentId: 'c1', message: 're' }, { actorId: '1' }] },
  { apiKey: 'comment', apiMethod: 'commentPostAnonymous', domainKey: 'comments', domainMethod: 'createAnonymous', args: [{ feedbackId: 'f1', message: 'anon' }, { actorId: '1' }] },
  { apiKey: 'comment', apiMethod: 'commentLivestream', domainKey: 'comments', domainMethod: 'commentLivestream', args: [{ videoId: 'v1', message: 'live' }, { actorId: '1' }] },
  { apiKey: 'comment', apiMethod: 'pinCommentLivestream', domainKey: 'comments', domainMethod: 'pinLivestreamComment', args: [{ videoId: 'v1', commentId: 'c1' }, { actorId: '1' }] },
  { apiKey: 'comment', apiMethod: 'commentVideo', domainKey: 'comments', domainMethod: 'publishVideoComment', args: [{ feedbackId: 'f1', videoPath: '/tmp/c.mp4' }, { actorId: '1' }] },

  // ReactionApi (4)
  { apiKey: 'reaction', apiMethod: 'reactPost', domainKey: 'interactions', domainMethod: 'reactToPost', args: [{ targetId: 'p1', reaction: 'like' }, { actorId: '1' }] },
  { apiKey: 'reaction', apiMethod: 'reactComment', domainKey: 'interactions', domainMethod: 'reactToComment', args: [{ commentId: 'c1', reaction: 'LOVE' }, { actorId: '1' }] },
  { apiKey: 'reaction', apiMethod: 'reactReel', domainKey: 'interactions', domainMethod: 'reactToReel', args: [{ videoId: 'v1', reaction: 'WOW' }, { actorId: '1' }] },
  { apiKey: 'reaction', apiMethod: 'scanReactions', domainKey: 'interactions', domainMethod: 'listReactions', args: [{ targetId: 'p1' }, { actorId: '1' }] },

  // ShareApi (5)
  { apiKey: 'share', apiMethod: 'shareWall', domainKey: 'interactions', domainMethod: 'shareToWall', args: [{ postId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'share', apiMethod: 'shareGroup', domainKey: 'interactions', domainMethod: 'shareToGroup', args: [{ postId: 'p1', groupId: 'g1' }, { actorId: '1' }] },
  { apiKey: 'share', apiMethod: 'shareStory', domainKey: 'interactions', domainMethod: 'shareToStory', args: [{ postId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'share', apiMethod: 'scanShares', domainKey: 'interactions', domainMethod: 'listReshares', args: [{ postId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'share', apiMethod: 'scrapeShareLink', domainKey: 'interactions', domainMethod: 'scrapeShareLink', args: ['https://example.invalid', { actorId: '1' }] },

  // StoryApi (5)
  { apiKey: 'story', apiMethod: 'postStory', domainKey: 'posts', domainMethod: 'publishStory', args: [{ photoId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'story', apiMethod: 'replyStory', domainKey: 'interactions', domainMethod: 'replyToStory', args: [{ storyId: 's1', message: 'nice' }, { actorId: '1' }] },
  { apiKey: 'story', apiMethod: 'reactStory', domainKey: 'interactions', domainMethod: 'reactToStory', args: [{ storyId: 's1', reaction: '👍' }, { actorId: '1' }] },
  { apiKey: 'story', apiMethod: 'increaseStoryView', domainKey: 'interactions', domainMethod: 'markStorySeen', args: [{ bucketId: 'b1', storyId: 's1' }, { actorId: '1' }] },
  { apiKey: 'story', apiMethod: 'updateStoryPrivacy', domainKey: 'interactions', domainMethod: 'updateStoryPrivacy', args: [{ audienceMode: 'PUBLIC' }, { actorId: '1' }] },

  // FriendApi (10)
  { apiKey: 'friend', apiMethod: 'scanFriends', domainKey: 'friends', domainMethod: 'listFriends', args: [{ maxItems: 10 }] },
  { apiKey: 'friend', apiMethod: 'scanFriendsByName', domainKey: 'friends', domainMethod: 'searchFriendsByName', args: ['alice', { maxItems: 10 }] },
  { apiKey: 'friend', apiMethod: 'scanPendingRequests', domainKey: 'friends', domainMethod: 'listPendingRequests', args: [{ maxItems: 10 }] },
  { apiKey: 'friend', apiMethod: 'scanFriendSuggestions', domainKey: 'friends', domainMethod: 'listSuggestions', args: [{ maxItems: 10 }] },
  { apiKey: 'friend', apiMethod: 'scanBirthdaysToday', domainKey: 'friends', domainMethod: 'listBirthdaysToday', args: [{ actorId: '1' }] },
  { apiKey: 'friend', apiMethod: 'addFriend', domainKey: 'friends', domainMethod: 'sendRequest', args: ['10002', { actorId: '1' }] },
  { apiKey: 'friend', apiMethod: 'acceptFriendRequest', domainKey: 'friends', domainMethod: 'acceptRequest', args: ['10002', { actorId: '1' }] },
  { apiKey: 'friend', apiMethod: 'unfriend', domainKey: 'friends', domainMethod: 'unfriend', args: ['10002', { actorId: '1' }] },
  { apiKey: 'friend', apiMethod: 'unfollowFriend', domainKey: 'friends', domainMethod: 'unfollow', args: ['10002', { actorId: '1' }] },
  { apiKey: 'friend', apiMethod: 'sendBirthdayWish', domainKey: 'friends', domainMethod: 'postBirthdayWish', args: [{ recipientId: '10002', message: 'hbd' }, { actorId: '1' }] },

  // GroupApi (38)
  { apiKey: 'group', apiMethod: 'validateGroupId', domainKey: 'groups', domainMethod: 'validateGroupIdentifier', args: ['g1', 'groupId'] },
  { apiKey: 'group', apiMethod: 'normalizeGroupId', domainKey: 'groups', domainMethod: 'normalizeGroupIdentifier', args: ['g1', 'groupId'] },
  { apiKey: 'group', apiMethod: 'parseGroupFeedPage', domainKey: 'groups', domainMethod: 'parseGroupFeedPage', args: [{}, 'g1'] },
  { apiKey: 'group', apiMethod: 'getGroupBasicInfo', domainKey: 'groups', domainMethod: 'getGroupBasicInfo', args: ['g1', { currentSection: 'discussion' }] },
  { apiKey: 'group', apiMethod: 'getGroupAboutInfo', domainKey: 'groups', domainMethod: 'getGroupAboutInfo', args: ['g1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'scanGroupInfo', domainKey: 'groups', domainMethod: 'getGroupInfo', args: ['g1', 'full', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'getGroupDiscussionContext', domainKey: 'groups', domainMethod: 'getGroupDiscussionContext', args: ['g1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'scanGroupMembers', domainKey: 'groups', domainMethod: 'listGroupMembers', args: ['g1', { maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'scanJoinedGroups', domainKey: 'groups', domainMethod: 'listJoinedGroups', args: [{ maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'scanGroupsByProfile', domainKey: 'groups', domainMethod: 'listProfileGroups', args: [{ userId: '10001' }] },
  { apiKey: 'group', apiMethod: 'scanManagedGroups', domainKey: 'groups', domainMethod: 'listManagedGroups', args: [{ maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'scanPendingGroups', domainKey: 'groups', domainMethod: 'listPendingGroupJoins', args: [{ maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'scanGroupsByKeyword', domainKey: 'groups', domainMethod: 'searchGroupsByKeyword', args: ['ts', { maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'scanGroupsByLocation', domainKey: 'groups', domainMethod: 'searchGroupsByLocation', args: ['ts', { locationId: 'loc-1' }] },
  { apiKey: 'group', apiMethod: 'scanGroupSuggestions', domainKey: 'groups', domainMethod: 'listGroupSuggestions', args: [{ maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'joinGroup', domainKey: 'groups', domainMethod: 'joinGroup', args: ['g1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'leaveGroup', domainKey: 'groups', domainMethod: 'leaveGroup', args: ['g1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'leavePendingGroup', domainKey: 'groups', domainMethod: 'cancelPendingJoin', args: ['g1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'scanJoinQuestions', domainKey: 'groups', domainMethod: 'getMembershipQuestions', args: ['g1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'answerJoinQuestions', domainKey: 'groups', domainMethod: 'answerMembershipQuestions', args: ['g1', [{ questionId: 'q1', answer: 'yes' }], { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'inviteFriendsToGroup', domainKey: 'groups', domainMethod: 'inviteMembers', args: ['g1', ['u1'], { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'createGroup', domainKey: 'groups', domainMethod: 'createGroup', args: [{ name: 'G1', privacy: 'PUBLIC' }, { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'updateGroupSettings', domainKey: 'groups', domainMethod: 'updateSettings', args: [{ groupId: 'g1' }, { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'scanGroupPosts', domainKey: 'groups', domainMethod: 'listGroupFeed', args: ['g1', { maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'scanGroupNewsFeed', domainKey: 'groups', domainMethod: 'listCrossGroupFeed', args: [{ maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'scanGroupPostsByKeyword', domainKey: 'groups', domainMethod: 'searchGroupPosts', args: ['g1', 'kw', { maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'schedulePostGroup', domainKey: 'groups', domainMethod: 'scheduleGroupPost', args: [{ groupId: 'g1', message: 'hi', scheduledTimeSec: 1700000000 }, { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'scanPendingPosts', domainKey: 'groups', domainMethod: 'listPendingGroupPosts', args: ['g1', { maxItems: 5 }] },
  { apiKey: 'group', apiMethod: 'acceptPendingPosts', domainKey: 'groups', domainMethod: 'approvePendingPosts', args: ['g1', [{ postId: 'p1' }], { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'acceptPendingPost', domainKey: 'groups', domainMethod: 'approvePendingPost', args: ['g1', { postId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'removePendingPosts', domainKey: 'groups', domainMethod: 'declinePendingPosts', args: ['g1', [{ postId: 'p1' }], { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'approvePostByAuthor', domainKey: 'groups', domainMethod: 'approvePostByAuthor', args: [{ groupId: 'g1', postId: 'p1' }, { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'approveParticipant', domainKey: 'groups', domainMethod: 'approveParticipant', args: ['g1', 'u1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'declineParticipant', domainKey: 'groups', domainMethod: 'declinePendingMember', args: ['g1', 'u1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'approveAllParticipants', domainKey: 'groups', domainMethod: 'approveAllPendingMembers', args: ['g1', 'q', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'shareAdminRights', domainKey: 'groups', domainMethod: 'inviteGroupAdmin', args: ['g1', 'u1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'shareModeratorRights', domainKey: 'groups', domainMethod: 'inviteGroupModerator', args: ['g1', 'u1', { actorId: '1' }] },
  { apiKey: 'group', apiMethod: 'acceptAdminRights', domainKey: 'groups', domainMethod: 'acceptGroupRoleInvite', args: ['g1', 'ADMIN', { actorId: '1' }] },

  // PageApi (36)
  { apiKey: 'page', apiMethod: 'scanManagedPages', domainKey: 'pages', domainMethod: 'listManaged', args: [{ actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'scanSwitcherPages', domainKey: 'pages', domainMethod: 'listSwitcher', args: [{ count: 10 }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'scanPagesByKeyword', domainKey: 'pages', domainMethod: 'search', args: ['coffee', { count: 10 }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'scanPageVideos', domainKey: 'pages', domainMethod: 'listVideos', args: ['pg1', { count: 10 }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'scanPageAds', domainKey: 'pages', domainMethod: 'searchAds', args: [{ query: 'coffee' }, { count: 10 }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'scanDeactivatedPages', domainKey: 'pages', domainMethod: 'listDeactivated', args: [{ actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'searchCategories', domainKey: 'pages', domainMethod: 'searchCategories', args: ['cafe', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'getBasicPageInfo', domainKey: 'pages', domainMethod: 'getBasicInfo', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'scanPageAbout', domainKey: 'pages', domainMethod: 'getAbout', args: ['pg1', { section: 'about' }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'scanPageIntro', domainKey: 'pages', domainMethod: 'getTimelineIntro', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'getPageTransparency', domainKey: 'pages', domainMethod: 'getTransparency', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'getBusinessInsight', domainKey: 'pages', domainMethod: 'getBusinessInsight', args: ['pg1', 'ev', 'metric', { actorId: '1' }, { timeoutMs: 100 }] },
  { apiKey: 'page', apiMethod: 'getDashboardInsights', domainKey: 'pages', domainMethod: 'getDashboardInsights', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'createPage', domainKey: 'pages', domainMethod: 'create', args: [{ name: 'Cafe', categoryIds: ['1'] }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'deletePage', domainKey: 'pages', domainMethod: 'delete', args: [{ pageId: 'pg1' }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'reactivatePage', domainKey: 'pages', domainMethod: 'reactivate', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'changePageName', domainKey: 'pages', domainMethod: 'changeName', args: [{ pageId: 'pg1', newName: 'NewCafe' }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'changePageCategory', domainKey: 'pages', domainMethod: 'updateCategory', args: ['pg1', ['1'], { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'changePageAddress', domainKey: 'pages', domainMethod: 'updateAddress', args: [{ pageId: 'pg1', street: '1 Main' }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'changePagePhone', domainKey: 'pages', domainMethod: 'updatePhone', args: [{ pageId: 'pg1', phone: '+15550100' }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'changePageEmail', domainKey: 'pages', domainMethod: 'updateEmail', args: ['pg1', 'p@example.invalid', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'setRestrictedCountries', domainKey: 'pages', domainMethod: 'updateCountryRestrictions', args: [{ pageId: 'pg1', countries: ['US'] }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'setCustomCta', domainKey: 'pages', domainMethod: 'setCustomCta', args: [{ pageId: 'pg1', label: 'Shop' }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'updatePageSetting', domainKey: 'pages', domainMethod: 'updateSetting', args: [{ pageId: 'pg1', key: 'k', value: true }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'removeCoverPhoto', domainKey: 'pages', domainMethod: 'removeCoverPhoto', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'deletePhoto', domainKey: 'pages', domainMethod: 'deletePhoto', args: ['pg1', 'ph1', { isCoverPhoto: true }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'likePage', domainKey: 'pages', domainMethod: 'like', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'followPage', domainKey: 'pages', domainMethod: 'follow', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'inviteFriendsToLikePage', domainKey: 'pages', domainMethod: 'inviteFriendsToLike', args: ['pg1', ['u1'], { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'invitePostLikersToLikePage', domainKey: 'pages', domainMethod: 'invitePostLikersToLike', args: ['pg1', 'p1', 'u1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'switchToPage', domainKey: 'pages', domainMethod: 'switchTo', args: [{ pageId: 'pg1' }] },
  { apiKey: 'page', apiMethod: 'getAdminPermissions', domainKey: 'pages', domainMethod: 'getAdminPermissions', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'listAdminInvites', domainKey: 'pages', domainMethod: 'listAdminInvites', args: ['u1', { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'inviteAdminPage', domainKey: 'pages', domainMethod: 'inviteAdmin', args: [{ pageId: 'pg1', userId: 'u1' }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'respondAdminInvite', domainKey: 'pages', domainMethod: 'respondAdminInvite', args: [{ pageId: 'pg1', accept: true }, { actorId: '1' }] },
  { apiKey: 'page', apiMethod: 'removeAdminPage', domainKey: 'pages', domainMethod: 'removeAdmin', args: [{ pageId: 'pg1', userId: 'u1' }, { actorId: '1' }] },

  // BusinessApi (25 methods)
  { apiKey: 'business', apiMethod: 'getToken', domainKey: 'business', domainMethod: 'getToken', args: [{ scope: 'business' }] },
  { apiKey: 'business', apiMethod: 'invalidateToken', domainKey: 'business', domainMethod: 'invalidateToken', args: ['business', 'bm1'], returnsVoid: true },
  { apiKey: 'business', apiMethod: 'summarizeQuality', domainKey: 'business', domainMethod: 'summarizeQuality', args: [{ status: 'ACTIVE' }, 1000, 'bm1'] },
  { apiKey: 'business', apiMethod: 'getBusinesses', domainKey: 'business', domainMethod: 'listBusinesses', args: [{ actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'getBusinessDetail', domainKey: 'business', domainMethod: 'getDetail', args: ['bm1', { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'getBusinessInfo', domainKey: 'business', domainMethod: 'getInfo', args: ['bm1', { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'getAccountQuality', domainKey: 'business', domainMethod: 'getAccountQuality', args: ['bm1', 1000, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'loadBusinessOverview', domainKey: 'business', domainMethod: 'loadOverview', args: ['bm1', 1000, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'getUserPagePermissions', domainKey: 'business', domainMethod: 'listUserPagePermissions', args: [{ actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'getOwnedPages', domainKey: 'business', domainMethod: 'listOwnedPages', args: ['bm1', { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'getDisabledPages', domainKey: 'business', domainMethod: 'listDisabledPages', args: ['bm1', { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'addPageToBusiness', domainKey: 'business', domainMethod: 'claimPage', args: [{ businessId: 'bm1', pageId: 'pg1' }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'addPagesToBusiness', domainKey: 'business', domainMethod: 'claimPages', args: ['bm1', ['pg1'], { role: 'ADMIN' }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'removePageFromBusiness', domainKey: 'business', domainMethod: 'removePage', args: [{ businessId: 'bm1', pageId: 'pg1' }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'removePagesFromBusiness', domainKey: 'business', domainMethod: 'removePages', args: ['bm1', ['pg1'], { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'addPageToAgency', domainKey: 'business', domainMethod: 'assignPageToAgency', args: [{ businessId: 'bm1', agencyId: 'ag1', pageId: 'pg1' }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'createAssetGroup', domainKey: 'business', domainMethod: 'createAssetGroup', args: [{ businessId: 'bm1', name: 'AG' }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'addPagesToAssetGroup', domainKey: 'business', domainMethod: 'addPagesToAssetGroup', args: [{ businessId: 'bm1', assetGroupId: 'ag1', pageIds: ['pg1'] }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'createAssetGroupWithPages', domainKey: 'business', domainMethod: 'createAssetGroupWithPages', args: [{ businessId: 'bm1', name: 'AG', pageIds: ['pg1'] }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'addPageAdmin', domainKey: 'business', domainMethod: 'assignUserToAsset', args: [{ businessId: 'bm1', userId: 'u1', assetId: 'pg1' }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'activatePage', domainKey: 'business', domainMethod: 'reactivateProfile', args: ['pg1', { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'renameBusiness', domainKey: 'business', domainMethod: 'renameBusiness', args: ['bm1', 'Acme', { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'addBackupAdmin', domainKey: 'business', domainMethod: 'addBackupUser', args: [{ businessId: 'bm1', email: 'b@example.invalid' }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'createBusiness', domainKey: 'business', domainMethod: 'createBusinessAccount', args: [{ name: 'Acme' }, { actorId: '1' }] },
  { apiKey: 'business', apiMethod: 'acceptBusinessInvitation', domainKey: 'business', domainMethod: 'acceptInvitation', args: [{ invitationCode: 'code' }, { actorId: '1' }] },

  // RecoveryApi (4)
  { apiKey: 'recovery', apiMethod: 'detectFlow', domainKey: 'recovery', domainMethod: 'detectFlow', args: ['https://web.example.invalid/checkpoint', '<html></html>', []] },
  { apiKey: 'recovery', apiMethod: 'extractStepToken', domainKey: 'recovery', domainMethod: 'extractStepToken', args: ['{"step_token":"s"}'] },
  { apiKey: 'recovery', apiMethod: 'startAccountUnlock', domainKey: 'recovery', domainMethod: 'runIdentityFlow', args: [{ recoveryUrl: 'https://web.example.invalid/r' }, { actorId: '1' }] },
  { apiKey: 'recovery', apiMethod: 'startIdentityVerification', domainKey: 'recovery', domainMethod: 'runVerificationFlow', args: [{ recoveryUrl: 'https://web.example.invalid/v' }, { actorId: '1' }] },

  // LivestreamApi (11)
  { apiKey: 'livestream', apiMethod: 'createLivestream', domainKey: 'livestream', domainMethod: 'create', args: [{ title: 'Live' }, { actorId: '1' }] },
  { apiKey: 'livestream', apiMethod: 'readyLivestream', domainKey: 'livestream', domainMethod: 'ready', args: [{ videoId: 'v1' }, { actorId: '1' }] },
  { apiKey: 'livestream', apiMethod: 'checkLiveStatus', domainKey: 'livestream', domainMethod: 'status', args: ['v1', { actorId: '1' }] },
  { apiKey: 'livestream', apiMethod: 'editTitle', domainKey: 'livestream', domainMethod: 'editTitle', args: [{ videoId: 'v1', title: 'Live2' }, { actorId: '1' }] },
  { apiKey: 'livestream', apiMethod: 'editMetadata', domainKey: 'livestream', domainMethod: 'editMetadata', args: [{ videoId: 'v1', description: 'd' }, { actorId: '1' }] },
  { apiKey: 'livestream', apiMethod: 'attachFeaturedLink', domainKey: 'livestream', domainMethod: 'attachFeaturedLink', args: [{ videoId: 'v1', linkUrl: 'https://example.invalid' }, { actorId: '1' }] },
  { apiKey: 'livestream', apiMethod: 'endLivestream', domainKey: 'livestream', domainMethod: 'end', args: [{ videoId: 'v1' }, { actorId: '1' }] },
  { apiKey: 'livestream', apiMethod: 'increaseLiveViews', domainKey: 'livestream', domainMethod: 'sendViewHeartbeat', args: [{ videoId: 'v1' }, { actorId: '1' }] },
  { apiKey: 'livestream', apiMethod: 'startRtmpStream', domainKey: 'livestream', domainMethod: 'startRtmpStream', args: [{ rtmpUrl: 'rtmps://live.example.invalid/app/k', inputPath: '/tmp/v.mp4' }] },
  { apiKey: 'livestream', apiMethod: 'stopRtmpStream', domainKey: 'livestream', domainMethod: 'stopStream', args: [{ stop: async () => undefined }, 500] },
  { apiKey: 'livestream', apiMethod: 'startLivestream', domainKey: 'livestream', domainMethod: 'startBroadcastSession', args: [{ title: 'Live', inputPath: '/tmp/v.mp4' }, { actorId: '1' }] },

  // UtilsApi (13 domain-delegated)
  { apiKey: 'utils', apiMethod: 'getCurrentUserId', domainKey: 'account', domainMethod: 'resolveActorId', args: [{ actorId: '1' }] },
  { apiKey: 'utils', apiMethod: 'changeLanguage', domainKey: 'account', domainMethod: 'updateLanguageLocale', args: ['en_US', { actorId: '1' }] },
  { apiKey: 'utils', apiMethod: 'switchProfile', domainKey: 'account', domainMethod: 'switchActor', args: [{ targetActorId: '20001' }] },
  { apiKey: 'utils', apiMethod: 'getRouteTokens', domainKey: 'account', domainMethod: 'getBulkRouteTokens', args: [['/me'], { actorId: '1' }] },
  { apiKey: 'utils', apiMethod: 'getRouteLink', domainKey: 'account', domainMethod: 'getRouteLink', args: ['10001', 'ABOUT_OVERVIEW'] },
  { apiKey: 'utils', apiMethod: 'encodeAppCollectionToken', domainKey: 'account', domainMethod: 'encodeAppCollectionToken', args: ['10001', '123', '456'] },
  { apiKey: 'utils', apiMethod: 'encodeAppSectionToken', domainKey: 'account', domainMethod: 'encodeAppSectionToken', args: ['10001', '123'] },
  { apiKey: 'utils', apiMethod: 'getCollectionToken', domainKey: 'account', domainMethod: 'getCollectionToken', args: ['10001', 'photos', { actorId: '1' }] },
  { apiKey: 'utils', apiMethod: 'getPostIdFromUrl', domainKey: 'account', domainMethod: 'getPostIdFromUrl', args: ['https://web.example.invalid/p/1', { actorId: '1' }] },
  { apiKey: 'utils', apiMethod: 'resolveEntityIdFromUrl', domainKey: 'account', domainMethod: 'resolveEntityIdFromUrl', args: ['https://web.example.invalid/u', { actorId: '1' }] },
  { apiKey: 'utils', apiMethod: 'resolveRedirectUrl', domainKey: 'account', domainMethod: 'resolveRedirectUrl', args: ['https://web.example.invalid/r', { maxHops: 2 }] },
  { apiKey: 'utils', apiMethod: 'downloadFromUrl', domainKey: 'media', domainMethod: 'downloadMediaFromUrl', args: ['https://cdn.example.invalid/a.png', { maxBytes: 100 }] },
  { apiKey: 'utils', apiMethod: 'scrapeShareLink', domainKey: 'interactions', domainMethod: 'scrapeShareLink', args: ['https://example.invalid', { actorId: '1' }] },
];

describe('MetaGraph top-level OOP API facade', () => {
  it('exposes MetaGraph class, createMetaGraph factory, all 16 *Api modules, domains, and destructurable execute', async () => {
    const cookieHeader = `${DEFAULT_WIRE_PROFILE.cookies.userId}=10001; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`;
    const viaStatic = await MetaGraph.create({ session: { cookies: cookieHeader } });
    const viaFactory = await createMetaGraph({ session: { cookies: cookieHeader } });

    for (const client of [viaStatic, viaFactory]) {
      expect(client).toBeInstanceOf(MetaGraph);
      expect(client.profile).toBeDefined();
      expect(client.registry).toBeDefined();
      expect(client.session).toBeDefined();
      expect(client.httpTransport).toBeDefined();
      expect(client.executor).toBeDefined();
      expect(client.domains).toBeDefined();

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

      const spy = vi.spyOn(client.executor, 'execute').mockResolvedValueOnce({
        operationKey: 'account.viewerProfile',
        docId: '1000000000000001',
        transport: 'http',
        data: { ok: true },
        raw: { frames: [], mergedData: {}, errors: [] },
        healed: false,
      });
      const { execute } = client;
      const result = await execute('account.viewerProfile', { userID: '10001' });
      expect(result.data).toEqual({ ok: true });
      expect(spy).toHaveBeenCalledWith('account.viewerProfile', { userID: '10001' }, undefined);
    }
  });

  it('delegates 100% of direct *Api methods across all 16 classes and covers every prototype method', () => {
    const { domains, stubsByDomain } = createMockDomains();
    const api = createApiModules(domains);
    const apiRecord = api as unknown as Record<string, object>;

    const domainsRecord = domains as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>;

    for (const testCase of DELEGATION_CASES) {
      const sentinel = { tag: `${testCase.apiKey}.${testCase.apiMethod}` };
      const stub = domainsRecord[testCase.domainKey]?.[testCase.domainMethod] ?? stubsByDomain[testCase.domainKey][testCase.domainMethod];
      expect(stub).toBeDefined();
      stub?.mockReset();
      stub?.mockReturnValueOnce(sentinel);

      const instance = apiRecord[testCase.apiKey] as Record<string, AnyFn>;
      const methodFn = instance[testCase.apiMethod];
      expect(typeof methodFn).toBe('function');

      const output = instance[testCase.apiMethod]?.(...testCase.args);
      if (testCase.returnsVoid === true) {
        expect(output).toBeUndefined();
      } else {
        expect(output).toBe(sentinel);
      }
      expect(stub).toHaveBeenCalledTimes(1);
      expect(stub).toHaveBeenCalledWith(...testCase.args);
    }

    const coveredByApi = new Map<string, Set<string>>();
    for (const testCase of DELEGATION_CASES) {
      const set = coveredByApi.get(testCase.apiKey) ?? new Set<string>();
      set.add(testCase.apiMethod);
      coveredByApi.set(testCase.apiKey, set);
    }
    coveredByApi.get('account')?.add('logoutAllDevices');
    coveredByApi.get('utils')?.add('spinText');
    coveredByApi.get('utils')?.add('formatCommentMessage');

    const uncovered: string[] = [];
    for (const apiKey of Object.keys(apiRecord)) {
      const instance = apiRecord[apiKey];
      if (instance === undefined) continue;
      const proto = Object.getPrototypeOf(instance) as object;
      const tested = coveredByApi.get(apiKey) ?? new Set<string>();
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor') continue;
        const descriptor = Object.getOwnPropertyDescriptor(proto, name);
        if (descriptor?.get !== undefined && descriptor.value === undefined) continue;
        if (!tested.has(name)) uncovered.push(`${apiKey}.${name}`);
      }
    }
    expect(uncovered).toEqual([]);
  });

  it('handles compound, getter, and shared text delegations cleanly', async () => {
    const { domains, stubsByDomain, tokenStoreSentinel, graphSentinel } = createMockDomains();
    const api = createApiModules(domains);

    const domainsRecord = domains as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>;
    const logoutStub = domainsRecord['account']?.['logoutDevices'] ?? stubsByDomain.account['logoutDevices'];
    logoutStub?.mockResolvedValue({ ok: true });
    await api.account.logoutAllDevices();
    expect(logoutStub).toHaveBeenNthCalledWith(1, undefined, { logoutAll: true });

    await api.account.logoutAllDevices({ actorId: '999', timeoutMs: 2500 });
    expect(logoutStub).toHaveBeenNthCalledWith(2, undefined, {
      actorId: '999',
      timeoutMs: 2500,
      logoutAll: true,
    });

    const storySentinel = { postId: 'story-1' };
    const publishStoryStub = domainsRecord['posts']?.['publishStory'] ?? stubsByDomain.posts['publishStory'];
    publishStoryStub?.mockResolvedValueOnce(storySentinel);
    await expect(api.story.postStory({ message: 'hi' }, { actorId: '10001' })).resolves.toBe(storySentinel);

    expect(api.business.tokenStore).toBe(tokenStoreSentinel);
    expect(api.business.graph).toBe(graphSentinel);
    expect(Object.keys(api.business)).toEqual([]);
    expect(Object.keys(api.auth)).toEqual([]);
    expect(_BULK_ROUTE_PARITY_CHECKS.every(Boolean)).toBe(true);

    expect(api.utils.spinText('{a|a}')).toBe('a');
    await expect(api.utils.formatCommentMessage('hello')).resolves.toEqual({
      text: 'hello',
      ranges: [],
      hasUrl: false,
    });
  });

  it('routes end-to-end calls through MetaGraph.create() executor cleanly', async () => {
    const client = await MetaGraph.create({
      session: {
        cookies: `${DEFAULT_WIRE_PROFILE.cookies.userId}=10001; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`,
      },
    });
    const spy = vi.spyOn(client.executor, 'execute').mockImplementation(async (operationKey) => {
      if (operationKey === 'posts.createPersonal') {
        return {
          operationKey,
          docId: '1000000000002001',
          transport: 'http',
          data: { story_create: { story_id: 'post-99' } },
          raw: { frames: [], mergedData: { story_create: { story_id: 'post-99' } }, errors: [] },
          healed: false,
        };
      }
      if (operationKey === 'account.viewerProfile') {
        return {
          operationKey,
          docId: '1000000000000001',
          transport: 'http',
          data: { id: '10001', name: 'Demo User' },
          raw: { frames: [], mergedData: {}, errors: [] },
          healed: false,
        };
      }
      const friendPayload = { friend_request_send: { friend_requestees: [{ id: '10002', friendship_status: 'OUTGOING_REQUEST' }] } };
      return {
        operationKey,
        docId: '1000000000005001',
        transport: 'http',
        data: friendPayload,
        raw: { frames: [], mergedData: friendPayload, errors: [] },
        healed: false,
      };
    });

    const postRes = await client.post.postToPersonal({ message: 'hi' });
    expect(postRes.postId).toBe('post-99');

    const profileRes = await client.account.scanProfileHeader('10001');
    expect(profileRes.name).toBe('Demo User');

    const friendRes = await client.friend.addFriend('10002');
    expect(friendRes.succeeded).toBe(true);

    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy.mock.calls.map((call) => call[0])).toEqual([
      'posts.createPersonal',
      'account.viewerProfile',
      'friends.sendRequest',
    ]);
  });

  it('guarantees reverse domain coverage and #private encapsulation on real MetaGraph instances', async () => {
    const client = await MetaGraph.create({
      session: {
        cookies: `${DEFAULT_WIRE_PROFILE.cookies.userId}=10001; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`,
      },
    });
    const direct = new MetaGraph({
      profile: client.profile,
      registry: client.registry,
      session: client.session,
      httpTransport: client.httpTransport,
      executor: client.executor,
      domains: client.domains,
    });
    expect(direct.domains).toBe(client.domains);
    expect(direct.profile).toBe(client.profile);
    expect(direct.business.tokenStore).toBe(client.domains.business.tokenStore);
    expect(direct.business.graph).toBe(client.domains.business.graph);
    expect(Object.keys(direct.business)).toEqual([]);
    expect(Object.keys(direct.auth)).toEqual([]);
    expect(JSON.stringify(direct.business)).toBe('{}');

    const coveredDomainMembers = new Set(DELEGATION_CASES.map((c) => `${c.domainKey}.${c.domainMethod}`));
    coveredDomainMembers.add('business.tokenStore');
    coveredDomainMembers.add('business.graph');

    const missingDomainMembers: string[] = [];
    for (const [domainKey, facade] of Object.entries(client.domains)) {
      for (const member of Object.keys(facade as Record<string, unknown>)) {
        const fq = `${domainKey}.${member}`;
        if (!coveredDomainMembers.has(fq)) missingDomainMembers.push(fq);
      }
    }
    expect(missingDomainMembers).toEqual([]);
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
    const { domains, stubsByDomain } = createMockDomains();
    const api = createApiModules(domains);
    const domainsRecord = domains as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>;
    const logoutStub = domainsRecord['account']?.['logoutDevices'] ?? stubsByDomain.account['logoutDevices'];
    logoutStub?.mockResolvedValue({ ok: true });

    await Reflect.apply(api.account.logoutAllDevices, api.account, [{ logoutAll: false, timeoutMs: 1200 }]);
    expect(logoutStub).toHaveBeenLastCalledWith(undefined, { timeoutMs: 1200, logoutAll: true });

    const protoBase = { expectedActorId: '99999', actorId: '88888' };
    const protoInherited: DomainCallOptions = Object.assign(
      Object.create(protoBase) as DomainCallOptions,
      {},
    );
    await api.account.logoutAllDevices(protoInherited);
    expect(logoutStub).toHaveBeenLastCalledWith(undefined, {
      actorId: '88888',
      expectedActorId: '99999',
      logoutAll: true,
    });

    await Reflect.apply(api.account.logoutAllDevices, api.account, [null]);
    expect(logoutStub).toHaveBeenLastCalledWith(undefined, { logoutAll: true });

    await Reflect.apply(api.account.logoutAllDevices, api.account, ['abc']);
    expect(logoutStub).toHaveBeenLastCalledWith(undefined, { logoutAll: true });
  });
});
