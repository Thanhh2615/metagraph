# Web Domains Reference (`client.<api>` & Standalone Functions)

MetaGraph exposes **16 top-level OOP API modules** directly on `MetaGraph` (`client.auth`, `client.account`, `client.setting`, `client.upload`, `client.post`, `client.comment`, `client.reaction`, `client.share`, `client.story`, `client.group`, `client.page`, `client.friend`, `client.business`, `client.recovery`, `client.livestream`, `client.utils`) backed by **12 standalone web domain namespaces** (232 registry operations across 13 `registry/web/*.json` manifests) bound directly to `client.domainContext`.

**Contents:** [Overview & Shared Seams](#overview--shared-seams) &middot; [`auth`](#1-auth--cookies-credentials-local-2fa--uid-liveness) &middot; [`account`](#2-account--profiles-security-2fa-rotation--actor-switching) &middot; [`media`](#3-media--safe-file-guard-photos--3-step-resumable-video) &middot; [`posts`](#4-posts--publishing-reels-stories-marketplace--feeds) &middot; [`comments`](#5-comments--listing-threaded-replies--livestream-pinning) &middot; [`interactions`](#6-interactions--reactions-reshares--stories) &middot; [`groups`](#7-groups--discovery-membership-feeds--moderation) &middot; [`pages`](#8-pages--listings-settings-name-change--admin-roles) &middot; [`friends`](#9-friends--directory-requests--birthday-wishes) &middot; [`business`](#10-business--scoped-tokens-graph-client--account-quality) &middot; [`recovery`](#11-recovery--identity-lock--verification-state-machines) &middot; [`livestream`](#12-livestream--broadcast-lifecycle-heartbeats--lazy-rtmp)

---

## Overview & Shared Seams

`MetaGraph.create(options?)` (or `createMetaGraph(options?)`) builds one shared `DomainContext` (`client.domainContext`) carrying `WireProfile`, `OperationRegistry`, `SessionStore`, `HttpTransport`, `GraphExecutor`, and optional `HostDrivers` (`page`, `logger`, `mailInbox`, `phoneVerifier`, `captchaSolver`). Every `*Api` class binds directly to that `DomainContext` with zero intermediate domain facade layer.

| Domain Namespace | Top-Level OOP API(s) | Responsibility | Manifest (`registry/web/`) | Optional Drivers / Peers |
| --- | --- | --- | --- | --- |
| `auth` | `client.auth` (`AuthApi`) | Cookies, credential FSM, local TOTP, batch UID checks | `auth.json` (1 op) | `PageDriver`, `MailInbox`, `CaptchaSolver` |
| `account` | `client.account`, `client.setting`, `client.utils` | Profile sections, password/2FA rotation, `switchActor`, scans | `account.json` (47 ops) | `PageDriver`, `MailInbox` |
| `media` | `client.upload`, `client.utils` | Symlink-safe media guard, photo upload, 3-step resumable video | HTTP upload paths + `posts.json` precheck | Local filesystem |
| `posts` | `client.post`, `client.story` | Personal/group/business/story/marketplace/reel publishing & feeds | `posts.json` (34) + `feed.json` (2) + `misc.json` (10) | — |
| `comments` | `client.comment` | Paginated comments, replies, anonymous group & livestream comments | `comments.json` (8 ops) | Optional resolver/uploader callbacks |
| `interactions` | `client.reaction`, `client.share`, `client.story`, `client.utils` | Canonical reactions, wall/group/story reshares, story replies | `interactions.json` (12 ops) | Optional target/share resolvers |
| `groups` | `client.group` | Lookup, join/questions, cross-group feed, pending moderation | `groups.json` (43 ops) | — |
| `pages` | `client.page` | Managed/ad listings, settings, name change, admin invites/removal | `pages.json` (37 ops) | `PageDriver`, `MailInbox` |
| `friends` | `client.friend` | Friend search, requests, suggestions, birthdays, birthday wishes | `friends.json` (10 ops) | — |
| `business` | `client.business` | `BusinessTokenStore`, `BusinessGraphClient`, asset ops, account quality | `business.json` (10 ops) | `MailInbox` |
| `recovery` | `client.recovery` | Flow detection, identity lock FSM, verification upload FSM | `recovery.json` (10 ops) | `PageDriver`, `MailInbox`, `PhoneVerifier`, `CaptchaSolver` |
| `livestream` | `client.livestream` | Broadcast lifecycle, view heartbeats, lazy FFmpeg RTMP streamer | `livestream.json` (8 ops) | Optional `fluent-ffmpeg`, `ffmpeg-static` |

### Bootstrap & Shared Call Conventions

```ts
import { account, MetaGraph } from 'metagraph';

const client = await MetaGraph.create({
  wireProfile: {
    origins: { web: 'https://your-host.example', business: 'https://business.your-host.example' },
  },
  session: { cookies: 'session_uid=10001; session_secret=token' },
});

// Option 1: top-level OOP API facade
const headerViaApi = await client.account.scanProfileHeader('10001', { timeoutMs: 10_000 });

// Option 2: tree-shakeable standalone domain function with client.domainContext
const headerDirect = await account.getProfileHeader(client.domainContext, '10001', { timeoutMs: 10_000 });
console.log(headerViaApi.id, headerDirect.name);
```

- **Per-call overrides (`DomainCallOptions`):** `actorId`, `expectedActorId`, `anonymous`, `transport` (`'http' | 'browser'`), `businessId`, `timeoutMs`, and `signal` (`AbortSignal`).
- **Bounded pagination (`PaginateCursorResult<T>`):** List operations return `{ items, pagesFetched, hasMore, nextCursor? }` using deduplicated cursor loops capped by `maxPages` and `maxItems`.
- **Standalone & OOP usage:** Call `client.<api>.*` for receiver-bound OOP ergonomics, or call exported standalone functions from `'metagraph'` namespaces (`auth`, `account`, `media`, `posts`, `comments`, `interactions`, `groups`, `pages`, `friends`, `business`, `recovery`, `livestream`) passing `ctx: DomainContext` directly (for example, `media.uploadVideo(client.domainContext, ...)`).
- **Cross-domain decoupling:** `comments`, `interactions`, and `recovery` avoid hard domain imports; inject pre-uploaded IDs or small callback ports (`FeedbackTargetResolver`, `CommentAttachmentUploader`, `InteractionTargetResolver`, `ShareTargetResolver`, `CheckpointPhotoUploader`).

---

## 1. `auth` — Cookies, Credentials, Local 2FA & UID Liveness

Handles cookie normalization/injection into `PageDriver`, browser login state machines, RFC 6238 SHA-1 TOTP generation, batch profile liveness checks, and neutral checkpoint URL/DOM classification.

| Function Group | Key Standalone Exports in `auth` | Notes |
| --- | --- | --- |
| Cookie helpers | `resolveDefaultCookieDomain`, `parseCookieString`, `formatCookieHeader`, `getPageCookieString`, `applyCookiesToPage` | `client.auth` defaults `profile` to `client.profile` unless explicitly overridden |
| Local TOTP 2FA | `normalizeTwoFactorSecret`, `generateTwoFactorCode`, `getTwoFactorCode` (and root `generateTotp`) | Pure Node `crypto` HMAC-SHA1; zero external API calls |
| Login FSMs | `loginWithCookies`, `loginWithCredentials`, `startLogin` (`'cookies' \| 'credentials' \| 'cookies_then_credentials'`) | Supports TOTP secrets, `MailInbox` codes, `CaptchaSolver`, consent auto-clear |
| Session & UID probes | `checkLiveUid`, `checkLiveUids`, `detectCheckpointFromUrl`, `inspectPageCheckpoint`, `isSessionAuthenticated`, `verifyScrapingWarning` | `checkLiveUids` accepts bounded `concurrency` and `AbortSignal` |

```ts
import { auth, createMetaGraph, generateTotp } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

// Local RFC 6238 TOTP (via AuthApi or core generateTotp)
const totp = client.auth.generate2faCode('JBSW Y3DP EHPK 3PXP');
const rawCode = generateTotp('JBSWY3DPEHPK3PXP');

// Cookie parsing using client.profile defaults + batch UID liveness probe
const cookies = client.auth.parseCookieString({ cookieString: 'session_uid=10001; session_secret=abc' });
const checks = await auth.checkLiveUids(client.domainContext, ['10001', '10002'], { concurrency: 2 });
console.log(totp.code, rawCode, cookies.length, checks);
```

---

## 2. `account` — Profiles, Security, 2FA Rotation & Actor Switching

Manages profile reads/mutations, bulk route token resolution, password/2FA security gates, contact cleanup, work/education hubs, cursor scans, and verified actor profile switching.

| Function Group | Key Standalone Exports in `account` | Notes |
| --- | --- | --- |
| Profile read & tokens | `encodeAppCollectionToken`, `encodeAppSectionToken`, `getRouteLink`, `getBulkRouteTokens`, `getProfileHeader`, `getProfileHovercard`, `getProfileAboutSection`, `getProfileInfoSections`, `getProfileOverview`, `getProfileBirthday`, `getProfileFriendCount`, `getProfileCreationDate` | `getProfileInfoSections` maps route enums (`PROFILE_ROUTE_PATHS`) to typed sections |
| Profile edits | `validateProfileName`, `updateProfileName`, `updateProfileBio`, `updateProfileAvatar`, `updateProfileCover`, `updateProfileGender`, `updateProfileWebsite`, `updateProfileAddress`, `setProfileLock`, `searchProfileHubs`, `updateWorkExperience`, `updateEducationExperience`, `updateLanguageLocale` | Mutating functions return `MutationOutcome` (`{ success, data?, raw? }`) |
| Security & contacts | `reauthenticatePassword`, `getTwoStepVerificationOptions`, `verifyTwoStepChallenge`, `isSecurityChangeBlocked`, `changePassword`, `listDeviceSessions`, `logoutDevices`, `rotateTwoFactorSecret`, `updatePrivacyToggle`, `updatePrivacySetting`, `updatePostPrivacy`, `listContactPoints`, `deleteContactPoint`, `removeUnusedEmails` | `rotateTwoFactorSecret` supports two-step verification + returns new secret |
| Actor switch & scans | `switchActor`, `getCollectionToken`, `searchProfiles`, `listProfileFollowers`, `listProfileFollowing`, `listProfileFriends`, `listProfilePhotos`, `listOwnedPages`, `listAccountFriends`, `resolveRedirectUrl`, `resolveEntityIdFromUrl`, `getPostIdFromUrl` | `switchActor` supports optional `operationKey` and cookie-verified browser fallback; `resolveEntityIdFromUrl` preserves 16+ digit BigInt UIDs |

```ts
import { account, createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });
const ctx = client.domainContext;

await account.updateProfileName(ctx, { firstName: 'Minh', lastName: 'Tran' });
const switched = await account.switchActor(ctx, { targetActorId: '20002' });
const rotation = await account.rotateTwoFactorSecret(ctx, { force: true });
console.log(switched.activeActorId, switched.method, rotation.success);
```

---

## 3. `media` — Safe File Guard, Photos & 3-Step Resumable Video

Validates local media files against symlink escapes and size ceilings (`readSafeMediaFile`), uploads feed/comment/checkpoint images with split composer (`farr`) / UFI (`file`) multipart payloads and 3-endpoint fallback, and coordinates 3-step resumable video transfers.

| Function Group | Key Standalone Exports in `media` | Notes |
| --- | --- | --- |
| Local security guard | `readSafeMediaFile` (`DEFAULT_MAX_MEDIA_BYTES`), `parseMediaCaptionSpec` | Enforces `lstat` non-symlink + realpath check, regular file check, byte limit, SHA-256 |
| Photo & attachments | `uploadPhoto` (`target: 'feed' \| 'comment' \| 'business'`), `uploadPhotos`, `uploadCheckpointMedia`, `toPhotoAttachments`, `toBusinessPhotoAttachments` | Rejects HTML upload responses; optional `useBrowserUpload` falls back to HTTP |
| 3-step video pipeline | `startVideoUpload`, `transferVideoBytes`, `receiveVideoUpload`, `uploadVideo`, `checkCopyrightPrecheck`, `toVideoAttachments`, `toBusinessVideoAttachments` | `uploadVideo` executes start -> binary transfer w/ `onProgress` -> receive -> optional precheck |
| Media downloads | `downloadMediaFromUrl`, `uploadAttachmentsWithRefresh`, `resolveRedirectUrl`, `isMediaUrlExpired` | Supports `refreshUrl` retry-once callback on expired/failed URLs (never retries `aborted`) |

```ts
import { createMetaGraph, media } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });
const ctx = client.domainContext;

const photo = await media.uploadPhoto(ctx, { filePath: './banner.png', target: 'feed' });
const video = await media.uploadVideo(ctx, {
  filePath: './demo.mp4',
  kind: 'post',
  onProgress: (p) => console.log(`${p.percent}%`),
});

// Low-level 3-step video control when orchestrating custom chunk retries
const session = await media.startVideoUpload(ctx, { size: 1_048_576, extension: 'mp4', source: 'composer' });
const attachments = [...media.toPhotoAttachments([photo]), ...media.toVideoAttachments([video])];
console.log(session.videoId, attachments.length);
```

---

## 4. `posts` — Publishing, Reels, Stories, Marketplace & Feeds

Publishes personal, group (including numeric IDs, vanity slugs, group URLs, and authenticated anonymous mode), business page, story, reel, and marketplace content, and exposes bounded feed search and post management mutations.

| Function Group | Key Standalone Exports in `posts` | Notes |
| --- | --- | --- |
| Post & story publish | `publishPersonalPost`, `publishGroupPost`, `publishBusinessPost`, `publishStory`, `updateStoryPrivacy` | `publishGroupPost` normalizes IDs/slugs/URLs; `{ anonymous: true }` preserves authenticated session cookies |
| Marketplace | `resolveMarketplaceId`, `publishMarketplaceListing`, `crossPostMarketplaceListing`, `getMarketplaceListingInfo`, `markMarketplaceListingsSeen`, `setMarketplaceLocation` | Supports `'product' \| 'vehicle' \| 'property'` listings |
| Reels | `publishReel`, `publishBusinessReel`, `getReelInfo` | Validates positive finite `scheduledPublishTime` on scheduled reels & business posts |
| Feeds & management | `listFeed`, `listNewsFeed`, `listProfilePosts`, `listGroupPosts`, `searchPosts`, `searchVideos`, `searchProfilePosts`, `listReelsFeed`, `listProfileReels`, `listProfilePhotos`, `searchMarketplace`, `listActivityPosts`, `getPostInfo`, `getPostsInfoBatch`, `editPostDate`, `deletePosts`, `setPostsPrivacy`, `deleteAllActivityPosts`, `searchLocationSuggestions`, `searchTagSuggestions`, `getComposerPresets`, `getLinkPreview`, `getGroupHighlightMentions`, `setLocale` | `listFeed` unifies 11 `FeedSource` modes behind cursor pagination |

```ts
import { createMetaGraph, posts } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });
const ctx = client.domainContext;

const post = await client.post.postToPersonal({
  message: { text: '{Hello|Hi} @[10002]', spin: true, resolveMentionName: async () => 'Alex' },
  privacy: 'EVERYONE',
});
const anonGroup = await posts.publishGroupPost(ctx, {
  groupId: '555444333',
  message: 'Anonymous question',
  anonymous: true,
});
const reel = await posts.publishReel(ctx, {
  videoId: '888777666',
  caption: 'Product walkthrough',
  scheduledPublishTime: Math.floor(Date.now() / 1000) + 3600,
});
console.log(post.postId, anonGroup.postId, reel.videoId);
```

---

## 5. `comments` — Listing, Threaded Replies & Livestream Pinning

Implements paginated comment reading and comment creation across posts, threaded replies, anonymous group contexts, uploaded video comments, and pinned livestream chat comments.

| Standalone Export (`comments`) | Signature Summary | Notes |
| --- | --- | --- |
| `listComments` | `(ctx, input: ListCommentsInput, options?) => Promise<ListCommentsResult>` | Cursor-paginated via `paginateCursor`; accepts `resolveTarget` callback |
| `isCurrentCommentTargetUrl` | `(currentUrl, identity, options?) => boolean` | Neutral HTTPS trusted-host permalink and `comment_id`/`reply_comment_id` guard |
| `createComment` / `replyComment` | `(ctx, input: CreateCommentInput \| ReplyCommentInput, options?) => Promise<CommentWriteResult>` | Supports `spin`, mentions, `navigateToTarget` skip-nav, blank `attachmentSources` skip, or `uploadAttachment` |
| `commentAnonymous` | `(ctx, input: CreateAnonymousCommentInput, options?) => Promise<CommentWriteResult>` | Posts under explicit `anonymousActorId` using active authenticated cookies |
| `commentLivestream` | `(ctx, input: CommentLivestreamInput, options?) => Promise<CommentWriteResult>` | Supports `'quick' \| 'post'` mode and optional `pin: true` |
| `pinLivestreamComment` | `(ctx, input: PinLivestreamCommentInput, options?) => Promise<CommentWriteResult>` | Pins an existing `commentId` on `videoId` |
| `publishVideoComment` | `(ctx, input: PublishVideoCommentInput, options?) => Promise<CommentWriteResult>` | Finalizes an uploaded comment video asset |

```ts
import { comments, createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });
const ctx = client.domainContext;

const page1 = await comments.listComments(ctx, { postId: '99887766', maxPages: 2 });
const created = await client.comment.commentPost({
  postId: '99887766',
  message: 'Helpful breakdown!',
  photoId: '77665544',
});
const reply = await comments.replyComment(ctx, {
  postId: '99887766',
  commentId: created.commentId ?? '112233',
  message: 'Thanks for sharing!',
});
console.log(page1.items.length, reply.feedbackId);
```

---

## 6. `interactions` — Reactions, Reshares & Stories

Provides canonical reaction mapping (`REACTION_TYPE_IDS`), post/comment/reel reactions, reaction & reshare cursor pagination, wall/group/story sharing, and ephemeral story interactions.

| Function Group | Key Standalone Exports in `interactions` | Notes |
| --- | --- | --- |
| Reactions | `reactToPost`, `reactToComment`, `reactToReel`, `listReactions` | Accepts `'like' \| 'love' \| 'wow' \| 'haha' \| 'sorry' \| 'anger' \| 'support' \| 'sad' \| 'angry' \| 'care' \| 'random'` |
| Reshares & scrape | `shareToWall`, `shareToGroup`, `shareToStory`, `listReshares`, `scrapeShareLink` | Accepts `ShareTargetResolver` to stay decoupled from `posts`/`media` |
| Stories | `replyToStory`, `reactToStory`, `markStorySeen`, `updateStoryPrivacy` | Uses `STORY_REACTION_EMOJIS` for lightweight story reactions |

```ts
import { createMetaGraph, interactions } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });
const ctx = client.domainContext;

const likeReactionId = interactions.REACTION_TYPE_IDS.like;
const reacted = await client.reaction.reactPost({ targetId: '99887766', reaction: 'care' });
const shared = await interactions.shareToGroup(ctx, {
  groupId: '555444333',
  postId: '99887766',
  message: 'Worth reading',
});
await interactions.reactToStory(ctx, { storyId: '445566', reaction: 'love' });
console.log(likeReactionId, reacted.reactionType, shared.postId);
```

---

## 7. `groups` — Discovery, Membership, Feeds & Moderation

Covers group lookup/slug resolution, joined/managed directory pagination, join/leave/question flows, scheduled & cross-group feeds, pending post/member moderation, and role invitations.

| Function Group | Key Standalone Exports in `groups` | Notes |
| --- | --- | --- |
| Identifiers & info | `validateGroupIdentifier`, `normalizeGroupIdentifier`, `getGroupBasicInfo`, `getGroupAboutInfo`, `getGroupInfo` (`'BASIC' \| 'ADVANCE' \| 'ALL'`), `getGroupDiscussionContext` | Accepts numeric IDs, vanity slugs, or group URLs |
| Lists & search | `listGroupMembers`, `listJoinedGroups`, `listProfileGroups`, `listManagedGroups`, `listPendingGroupJoins`, `searchGroupsByKeyword`, `searchGroupsByLocation`, `listGroupSuggestions` | All directory listings are bounded cursor queries |
| Membership & setup | `joinGroup`, `leaveGroup`, `cancelPendingJoin`, `getMembershipQuestions`, `answerMembershipQuestions`, `inviteMembers`, `createGroup`, `updateGroupSettings` | `joinGroup` automatically resolves numeric IDs when given a vanity slug or URL |
| Feed & moderation | `parseGroupFeedPage`, `listGroupFeed`, `listCrossGroupFeed`, `searchGroupPosts`, `scheduleGroupPost`, `listPendingGroupPosts`, `approvePendingPosts`, `approvePendingPost`, `declinePendingPosts`, `approvePostByAuthor`, `approveParticipant`, `declinePendingMember`, `approveAllPendingMembers`, `inviteGroupAdmin`, `inviteGroupModerator`, `acceptGroupRoleInvite` | `listPendingGroupPosts` caps `authorId`-filtered searches to `maxPages: 1` for accurate cursors |

```ts
import { createMetaGraph, groups } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });
const ctx = client.domainContext;

const joined = await groups.joinGroup(ctx, 'engineering-guild');
const pending = await groups.listPendingGroupPosts(ctx, '555444333', { maxPages: 1 });
const firstPending = pending.items[0];
if (firstPending?.postId !== undefined && firstPending.authorId !== undefined) {
  await groups.approvePendingPost(ctx, '555444333', {
    postId: firstPending.postId,
    authorId: firstPending.authorId,
  });
}
console.log(joined.groupId, joined.state);
```

---

## 8. `pages` — Listings, Settings, Name Change & Admin Roles

Handles managed/switcher/ad/video page queries, creation/deletion/reactivation, REST + `ServerRedirect` page name updates, custom CTAs, actor switching (`switchToPage`), and admin invitation/removal flows.

| Function Group | Key Standalone Exports in `pages` | Notes |
| --- | --- | --- |
| Queries & insights | `listManagedPages`, `listSwitcherPages`, `searchPages`, `listPageVideos`, `searchPageAds`, `listDeactivatedPages`, `searchPageCategories`, `getPageBasicInfo`, `getPageAbout`, `getPageTimelineIntro`, `getPageTransparency`, `getBusinessPageInsight`, `getPageDashboardInsights` | `searchPageAds` queries public ad archive records with optional country/keyword filters |
| Lifecycle & settings | `createPage`, `deletePage`, `reactivatePage`, `changePageName`, `updatePageCategory`, `updatePageAddress`, `updatePagePhone`, `updatePageEmail`, `updatePageCountryRestrictions`, `setPageCustomCta`, `updatePageSetting`, `removePageCoverPhoto`, `deletePagePhoto`, `likePage`, `followPage`, `inviteFriendsToLikePage`, `invitePostLikersToLikePage`, `switchToPage` | `deletePage` verifies password re-auth first; `changePageName` surfaces `twoFactorRequired` + `encryptedContext` |
| Admin roles | `getPageAdminPermissions`, `listPageAdminInvites`, `invitePageAdmin`, `respondPageAdminInvite`, `removePageAdmin` | `removePageAdmin` supports direct `otpCode` or `MailInbox` OTP polling (`pollEmailOtp: true`) |

```ts
import { createMetaGraph, pages } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });
const ctx = client.domainContext;

const page = await pages.createPage(ctx, { name: 'Acme Studio', categoryIds: ['2201'] });
const rename = await pages.changePageName(ctx, { newName: 'Acme Lab', pageId: page.pageId ?? '30001' });
const invite = await pages.invitePageAdmin(ctx, {
  pageId: page.pageId ?? '30001',
  targetUserId: '10002',
  password: 'current-password',
  roleType: 'PARTIAL_ACCESS',
});
console.log(rename.success, rename.twoFactorRequired, invite.invited);
```

---

## 9. `friends` — Directory, Requests & Birthday Wishes

Provides paginated friend list, search, pending request, suggestion, and birthday queries alongside friend relationship mutations and spun birthday wall wishes.

| Function Group | Key Standalone Exports in `friends` | Notes |
| --- | --- | --- |
| Read & search | `listFriends`, `searchFriendsByName`, `listPendingRequests`, `listSuggestions`, `listBirthdaysToday` | Returns deduplicated `PaginateCursorResult` lists (except `listBirthdaysToday` returning `FriendBirthdayEntry[]`) |
| Relationship actions | `sendRequest`, `acceptRequest`, `unfriend`, `unfollow`, `postBirthdayWish` | Rejects empty `{}` confirmation payloads; `postBirthdayWish` supports `spin` text options |

```ts
import { createMetaGraph, friends } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });
const ctx = client.domainContext;

const directory = await friends.listFriends(ctx, { maxPages: 2, pageSize: 20 });
await client.friend.addFriend('10002', { acknowledgeWarning: true });
await friends.postBirthdayWish(ctx, {
  targetUserId: '10002',
  message: '{Happy Birthday!|Best wishes!}',
  spin: true,
});
console.log(directory.items.length, directory.hasMore);
```

---

## 10. `business` — Scoped Tokens, Graph Client & Account Quality

Combines `BusinessTokenStore` (explicit `businessId`-scoped caching with `SingleFlight`), `BusinessGraphClient` (`bearer`/`query` auth + automatic single `forceRefresh: true` retry on codes `102`/`190`/`463`/`467`), bounded `summarizeAccountQuality`, and Business Manager asset workflows. `client.business` encapsulates a shared `#tokenStore` and `#graph` exposed via prototype getters.

| Surface | Key Standalone Exports in `business` / `client.business` | Notes |
| --- | --- | --- |
| Token & Graph client | `BusinessTokenStore`, `BusinessGraphClient`, `summarizeAccountQuality` (getters `client.business.tokenStore`, `client.business.graph`) | `BusinessTokenStore` requires explicit `businessId`; `graph.getAll` strips stale `access_token` on retry and guards `https:` first-party origins on `paging.next` |
| BM queries | `listBusinesses`, `getBusinessDetail`, `getBusinessInfo`, `getAccountQuality`, `loadOverview`, `listUserPagePermissions`, `listOwnedPages`, `listDisabledPages` | `summarizeAccountQuality` computes deterministic 180-day appeal deadlines only when restricted or explicit deadline exists |
| Assets & BM ops | `claimPage`, `claimPages`, `removePage`, `removePages`, `assignPageToAgency`, `createAssetGroup`, `addPagesToAssetGroup`, `createAssetGroupWithPages`, `assignUserToAsset`, `reactivateProfile`, `renameBusiness`, `addBackupUser`, `createBusinessAccount`, `acceptInvitation` | `addPagesToAssetGroup` enforces `/^[A-Za-z0-9_-]{1,100}$/` against path traversal; `claimPage` supports optional `MailInbox` OTP polling |

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const tokenEntry = await client.business.getToken({ scope: 'business', businessId: '991122' });
const overview = await client.business.loadOverview('991122');
const quality = client.business.summarizeQuality(overview.raw, Date.now(), '991122');

const graphData = await client.business.graph.get('/991122/owned_pages', {
  businessId: '991122',
  authMode: 'query',
});
console.log(tokenEntry.scope, quality.status, quality.appealDaysRemaining, graphData);
```

---

## 11. `recovery` — Identity Lock & Verification State Machines

Detects checkpoint/lock states via neutral classification (`account_lock`, `identity_verification`, `scraping_warning`, `unknown`) and executes bounded finite-state workflows integrating `CaptchaSolver`, `PhoneVerifier`, `MailInbox`, and checkpoint media uploaders.

| Standalone Export (`recovery`) | Signature / Role | Notes |
| --- | --- | --- |
| `detectRecoveryFlow` | `(url: string, html?: string, customRules?: readonly RecoveryRule[]) => RecoveryDetectionResult` | Inspects URL rules and bounded HTML hints; extracts optional initial `stepToken` (`client.recovery.detectFlow`) |
| `extractStepToken` | `(htmlOrPayload: string) => string \| undefined` | Linear regexes capped at `512_000` chars to avoid catastrophic backtracking |
| `runIdentityFlow` | `(ctx, input: RunIdentityFlowInput, options?) => Promise<IdentityFlowResult>` | FSM across confirmation, anti-scripting, `CaptchaSolver`/birthday/`MailInbox` OTP/SMS halt, contact review, password change, and outro |
| `runVerificationFlow` | `(ctx, input: RunVerificationFlowInput, options?) => Promise<VerificationFlowResult>` | Bounded FSM across `CaptchaSolver`, `PhoneVerifier` (always releases in `finally`), and checkpoint media uploaders |

```ts
import { createMetaGraph, media } from 'metagraph';

const client = await createMetaGraph({
  session: { cookies: 'session_uid=10001; session_secret=abc' },
  drivers: {
    captchaSolver: { solve: async () => 'solved-captcha-token' },
    phoneVerifier: {
      requestNumber: async () => ({ requestId: 'alloc-1', phoneNumber: '+15550199', countryCode: 'US' }),
      waitForCode: async () => '739104',
      release: async () => undefined,
    },
  },
});

const detection = client.recovery.detectFlow('https://your-host.example/checkpoint/appeal/');
if (detection.flow === 'identity_verification') {
  const res = await client.recovery.runVerificationFlow({
    uploadCheckpointPhoto: async (path) =>
      (await media.uploadCheckpointMedia(client.domainContext, { filePath: path })).handle,
    imagePath: './portrait.jpg',
  });
  console.log(res.status, res.reason); // e.g., 'awaiting_review' | 'requires_manual_selfie'
}
```

---

## 12. `livestream` — Broadcast Lifecycle, Heartbeats & Lazy RTMP

Coordinates broadcast creation, pre-live readiness polling, metadata/link updates, view heartbeats via `HttpTransport`, and optional RTMP FFmpeg ingest streaming.

| Function Group | Key Standalone Exports in `livestream` | Notes |
| --- | --- | --- |
| Broadcast lifecycle | `createBroadcast`, `readyBroadcast`, `getBroadcastStatus`, `editBroadcastTitle`, `editBroadcastMetadata`, `attachFeaturedLink`, `endBroadcast` | `createBroadcast` supports personal `privacyBaseState` or group/target `to_id` audience |
| View heartbeats | `sendViewHeartbeat` | Uses `ctx.http.requestRaw` + `WireProfile.paths.liveViewHeartbeat` for token bootstrap & active view ticks |
| Lazy RTMP streamer | `startRtmpStream`, `stopStream` (plus `validateRtmpTarget`, `redactRtmpUrl`) | Lazily `import()`s optional `fluent-ffmpeg` and `ffmpeg-static` only when streaming starts; scrubs stream keys via `redactRtmpUrl` |
| Session orchestrator | `startBroadcastSession` | Validates `inputPath`/`rtmpUrl` upfront, links `handle.done` errors to abort polling cleanly, and guarantees `stopStream` cleanup in `finally` |

```ts
import { createMetaGraph, livestream } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });
const ctx = client.domainContext;

const created = await client.livestream.createLivestream({
  title: 'Release Demo',
  privacyBaseState: 'EVERYONE',
});

// Send initial view-heartbeat bootstrap token request
const hb = await livestream.sendViewHeartbeat(ctx, { videoId: created.videoId });
console.log(created.rtmpIngestUrl, hb.token);

// Full managed session (requires optional fluent-ffmpeg + ffmpeg-static peers or injected ffmpegFactory)
const summary = await livestream.startBroadcastSession(ctx, {
  videoId: created.videoId,
  rtmpUrl: created.rtmpIngestUrl,
  inputPath: './broadcast.mp4',
  durationSeconds: 300,
});
console.log(summary.startedLive, summary.finalStatus);
```

---

[Back to Documentation Index](README.md) &middot; [API Reference](api-reference.md)
