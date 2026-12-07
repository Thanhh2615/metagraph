# Web Domains Reference (`client.domains`)

MetaGraph exposes 12 strongly typed web domain modules on `client.domains` (`DomainModules`, 232 registry operations across 13 `registry/web/*.json` manifests) alongside tree-shakeable namespace and function exports from the package root.

**Contents:** [Overview & Shared Seams](#overview--shared-seams) &middot; [`auth`](#1-auth--cookies-credentials-local-2fa--uid-liveness) &middot; [`account`](#2-account--profiles-security-2fa-rotation--actor-switching) &middot; [`media`](#3-media--safe-file-guard-photos--3-step-resumable-video) &middot; [`posts`](#4-posts--publishing-reels-stories-marketplace--feeds) &middot; [`comments`](#5-comments--listing-threaded-replies--livestream-pinning) &middot; [`interactions`](#6-interactions--reactions-reshares--stories) &middot; [`groups`](#7-groups--discovery-membership-feeds--moderation) &middot; [`pages`](#8-pages--listings-settings-name-change--admin-roles) &middot; [`friends`](#9-friends--directory-requests--birthday-wishes) &middot; [`business`](#10-business--scoped-tokens-graph-client--account-quality) &middot; [`recovery`](#11-recovery--identity-lock--verification-state-machines) &middot; [`livestream`](#12-livestream--broadcast-lifecycle-heartbeats--lazy-rtmp)

---

## Overview & Shared Seams

All 12 domain facades are instantiated by `createDomains(ctx)` inside `createMetaGraph(options?)` and share the same `WireProfile`, `OperationRegistry`, `SessionStore`, `HttpTransport`, `GraphExecutor`, and optional `HostDrivers` (`page`, `logger`, `mailInbox`, `phoneVerifier`, `captchaSolver`).

| Namespace | Responsibility | Manifest (`registry/web/`) | Optional Drivers / Peers |
| --- | --- | --- | --- |
| `client.domains.auth` | Cookies, credential FSM, local TOTP, batch UID checks | `auth.json` (1 op) | `PageDriver`, `MailInbox`, `CaptchaSolver` |
| `client.domains.account` | Profile sections, password/2FA rotation, `switchActor`, scans | `account.json` (47 ops) | `PageDriver`, `MailInbox` |
| `client.domains.media` | Symlink-safe media guard, photo upload, 3-step resumable video | Uses HTTP upload paths + `posts.json` precheck | Local filesystem |
| `client.domains.posts` | Personal/group/business/story/marketplace/reel publishing & feeds | `posts.json` (34) + `feed.json` (2) + `misc.json` (10) | — |
| `client.domains.comments` | Paginated comments, replies, anonymous group & livestream comments | `comments.json` (8 ops) | Optional resolver/uploader callbacks |
| `client.domains.interactions` | Canonical reactions, wall/group/story reshares, story replies | `interactions.json` (12 ops) | Optional target/share resolvers |
| `client.domains.groups` | Lookup, join/questions, cross-group feed, pending moderation | `groups.json` (43 ops) | — |
| `client.domains.pages` | Managed/ad listings, settings, name change, admin invites/removal | `pages.json` (37 ops) | `PageDriver`, `MailInbox` |
| `client.domains.friends` | Friend search, requests, suggestions, birthdays, birthday wishes | `friends.json` (10 ops) | — |
| `client.domains.business` | `BusinessTokenStore`, `BusinessGraphClient`, asset ops, account quality | `business.json` (10 ops) | `MailInbox` |
| `client.domains.recovery` | Flow detection, identity lock FSM, verification upload FSM | `recovery.json` (10 ops) | `PageDriver`, `MailInbox`, `PhoneVerifier`, `CaptchaSolver` |
| `client.domains.livestream` | Broadcast lifecycle, view heartbeats, lazy FFmpeg RTMP streamer | `livestream.json` (8 ops) | Optional `fluent-ffmpeg`, `ffmpeg-static` |

### Bootstrap & Shared Call Conventions

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({
  wireProfile: {
    origins: { web: 'https://your-host.example', business: 'https://business.your-host.example' },
  },
  session: { cookies: 'session_uid=10001; session_secret=token' },
});

const header = await client.domains.account.getProfileHeader('10001', { timeoutMs: 10_000 });
console.log(header.id, header.name);
```

- **Per-call overrides (`DomainCallOptions`):** `actorId`, `expectedActorId`, `anonymous`, `transport` (`'http' | 'browser'`), `businessId`, `timeoutMs`, and `signal` (`AbortSignal`).
- **Bounded pagination (`PaginateCursorResult<T>`):** List operations return `{ items, pagesFetched, hasMore, nextCursor? }` using deduplicated cursor loops capped by `maxPages` and `maxItems`.
- **Standalone & namespaced usage:** Root `'metagraph'` exports namespaced modules (`auth`, `account`, `media`, `posts`, `comments`, `interactions`, `groups`, `pages`, `friends`, `business`, `recovery`, `livestream`), `createDomains`, and each `create*Domain(ctx)` factory (for example, `media.uploadVideo(ctx, ...)` or `livestream.createBroadcast(ctx, ...)`).
- **Cross-domain decoupling:** `comments`, `interactions`, and `recovery` avoid hard domain imports; inject pre-uploaded IDs or small callback ports (`FeedbackTargetResolver`, `CommentAttachmentUploader`, `InteractionTargetResolver`, `ShareTargetResolver`, `CheckpointPhotoUploader`).

---

## 1. `auth` — Cookies, Credentials, Local 2FA & UID Liveness

Handles cookie normalization/injection into `PageDriver`, browser login state machines, RFC 6238 SHA-1 TOTP generation, batch profile liveness checks, and neutral checkpoint URL/DOM classification.

| Method Group | Key Exports / Methods on `client.domains.auth` | Notes |
| --- | --- | --- |
| Cookie helpers | `resolveDefaultCookieDomain`, `parseCookieString`, `formatCookieHeader`, `getPageCookieString`, `applyCookiesToPage` | Bound facade defaults `profile` to `client.profile` unless explicitly overridden |
| Local TOTP 2FA | `normalizeTwoFactorSecret`, `generateTwoFactorCode`, `getTwoFactorCode` (and root `generateTotp`) | Pure Node `crypto` HMAC-SHA1; zero external API calls |
| Login FSMs | `loginWithCookies`, `loginWithCredentials`, `startLogin` (`'cookies' \| 'credentials' \| 'cookies_then_credentials'`) | Supports TOTP secrets, `MailInbox` codes, `CaptchaSolver`, consent auto-clear |
| Session & UID probes | `checkLiveUid`, `checkLiveUids`, `detectCheckpointFromUrl`, `inspectPageCheckpoint`, `isSessionAuthenticated`, `verifyScrapingWarning` | `checkLiveUids` accepts bounded `concurrency` and `AbortSignal` |

```ts
import { createMetaGraph, generateTotp } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

// Local RFC 6238 TOTP (via auth helper or core generateTotp)
const totp = client.domains.auth.generateTwoFactorCode('JBSW Y3DP EHPK 3PXP');
const rawCode = generateTotp('JBSWY3DPEHPK3PXP');

// Cookie parsing using client.profile defaults + batch UID liveness probe
const cookies = client.domains.auth.parseCookieString({ cookieString: 'session_uid=10001; session_secret=abc' });
const checks = await client.domains.auth.checkLiveUids(['10001', '10002'], { concurrency: 2 });
console.log(totp.code, rawCode, cookies.length, checks);
```

---

## 2. `account` — Profiles, Security, 2FA Rotation & Actor Switching

Manages profile reads/mutations, bulk route token resolution, password/2FA security gates, contact cleanup, work/education hubs, cursor scans, and actor profile switching.

| Method Group | Key Exports / Methods on `client.domains.account` | Notes |
| --- | --- | --- |
| Profile read & tokens | `encodeAppCollectionToken`, `encodeAppSectionToken`, `getRouteLink`, `getBulkRouteTokens`, `getProfileHeader`, `getProfileHovercard`, `getProfileAboutSection`, `getProfileInfoSections`, `getProfileOverview`, `getProfileBirthday`, `getProfileFriendCount`, `getProfileCreationDate` | `getProfileInfoSections` maps route enums (`PROFILE_ROUTE_PATHS`) to typed sections |
| Profile edits | `validateProfileName`, `updateProfileName`, `updateProfileBio`, `updateProfileAvatar`, `updateProfileCover`, `updateProfileGender`, `updateProfileWebsite`, `updateProfileAddress`, `setProfileLock`, `searchProfileHubs`, `updateWorkExperience`, `updateEducationExperience`, `updateLanguageLocale` | Mutating methods return `MutationOutcome` (`{ success, data?, raw? }`) |
| Security & contacts | `reauthenticatePassword`, `getTwoStepVerificationOptions`, `verifyTwoStepChallenge`, `isSecurityChangeBlocked`, `changePassword`, `listDeviceSessions`, `logoutDevices`, `rotateTwoFactorSecret`, `updatePrivacyToggle`, `updatePrivacySetting`, `updatePostPrivacy`, `listContactPoints`, `deleteContactPoint`, `removeUnusedEmails` | `rotateTwoFactorSecret` supports two-step verification + returns new secret |
| Actor switch & scans | `switchActor`, `getCollectionToken`, `searchProfiles`, `listProfileFollowers`, `listProfileFollowing`, `listProfileFriends`, `listProfilePhotos`, `listOwnedPages`, `listAccountFriends`, `resolveRedirectUrl`, `resolveEntityIdFromUrl`, `getPostIdFromUrl` | `switchActor` updates `SessionStore` with GraphQL -> REST -> browser fallback |

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

await client.domains.account.updateProfileName({ firstName: 'Minh', lastName: 'Tran' });
const switched = await client.domains.account.switchActor({ targetActorId: '20002' });
const rotation = await client.domains.account.rotateTwoFactorSecret({ force: true });
console.log(switched.activeActorId, switched.method, rotation.success);
```

---

## 3. `media` — Safe File Guard, Photos & 3-Step Resumable Video

Validates local media files against symlink escapes and size ceilings (`readSafeMediaFile`), uploads feed/comment/checkpoint images, and coordinates 3-step resumable video transfers.

| Method Group | Key Exports / Methods on `client.domains.media` | Notes |
| --- | --- | --- |
| Local security guard | `readSafeMediaFile` (`DEFAULT_MAX_MEDIA_BYTES`), `parseMediaCaptionSpec` | Enforces `lstat` non-symlink + realpath check, regular file check, byte limit, SHA-256 |
| Photo & attachments | `uploadPhoto` (`target: 'feed' \| 'comment' \| 'business'`), `uploadPhotos`, `uploadCheckpointMedia`, `toPhotoAttachments`, `toBusinessPhotoAttachments` | `uploadCheckpointMedia` returns `{ handle, mimeType, size, sha256 }` |
| 3-step video pipeline | `startVideoUpload`, `transferVideoBytes`, `receiveVideoUpload`, `uploadVideo`, `checkCopyrightPrecheck`, `toVideoAttachments`, `toBusinessVideoAttachments` | `uploadVideo` executes start -> binary transfer w/ `onProgress` -> receive -> optional precheck |
| Media downloads | `downloadMediaFromUrl`, `resolveRedirectUrl`, `isMediaUrlExpired` | Validates target directories and HTTP download byte limits |

```ts
import { createMetaGraph, media } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const photo = await client.domains.media.uploadPhoto({ filePath: './banner.png', target: 'feed' });
const video = await client.domains.media.uploadVideo({
  filePath: './demo.mp4',
  kind: 'post',
  onProgress: (p) => console.log(`${p.percent}%`),
});

// Low-level 3-step video control when orchestrating custom chunk retries
const session = await client.domains.media.startVideoUpload({ size: 1_048_576, extension: 'mp4', source: 'composer' });
const attachments = [...media.toPhotoAttachments([photo]), ...media.toVideoAttachments([video])];
console.log(session.videoId, attachments.length);
```

---

## 4. `posts` — Publishing, Reels, Stories, Marketplace & Feeds

Publishes personal, group (including authenticated anonymous mode), business page, story, reel, and marketplace content, and exposes bounded feed search and post management mutations.

| Method Group | Key Exports / Methods on `client.domains.posts` | Notes |
| --- | --- | --- |
| Post & story publish | `publishPersonalPost`, `publishGroupPost`, `publishBusinessPost`, `publishStory`, `updateStoryPrivacy` | `publishGroupPost({ anonymous: true })` preserves authenticated session cookies while using anonymous actor ID |
| Marketplace | `resolveMarketplaceId`, `publishMarketplaceListing`, `crossPostMarketplaceListing`, `getMarketplaceListingInfo`, `markMarketplaceListingsSeen`, `setMarketplaceLocation` | Supports `'product' \| 'vehicle' \| 'property'` listings |
| Reels | `publishReel`, `publishBusinessReel`, `getReelInfo` | Validates positive finite `scheduledPublishTime` on scheduled reels & business posts |
| Feeds & management | `listFeed`, `listNewsFeed`, `listProfilePosts`, `listGroupPosts`, `searchPosts`, `searchVideos`, `searchProfilePosts`, `listReelsFeed`, `listProfileReels`, `listProfilePhotos`, `searchMarketplace`, `listActivityPosts`, `getPostInfo`, `getPostsInfoBatch`, `editPostDate`, `deletePosts`, `setPostsPrivacy`, `deleteAllActivityPosts`, `searchLocationSuggestions`, `searchTagSuggestions`, `getComposerPresets`, `getLinkPreview`, `getGroupHighlightMentions`, `setLocale` | `listFeed` unifies 11 `FeedSource` modes behind cursor pagination |

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const post = await client.domains.posts.publishPersonalPost({
  message: { text: '{Hello|Hi} @[10002]', spin: true, resolveMentionName: async () => 'Alex' },
  privacy: 'EVERYONE',
});
const anonGroup = await client.domains.posts.publishGroupPost({
  groupId: '555444333',
  message: 'Anonymous question',
  anonymous: true,
});
const reel = await client.domains.posts.publishReel({
  videoId: '888777666',
  caption: 'Product walkthrough',
  scheduledPublishTime: Math.floor(Date.now() / 1000) + 3600,
});
console.log(post.postId, anonGroup.postId, reel.videoId);
```

---

## 5. `comments` — Listing, Threaded Replies & Livestream Pinning

Implements paginated comment reading and comment creation across posts, threaded replies, anonymous group contexts, uploaded video comments, and pinned livestream chat comments.

| Method | Signature Summary on `client.domains.comments` | Notes |
| --- | --- | --- |
| `list` | `(input: ListCommentsInput, options?) => Promise<ListCommentsResult>` | Cursor-paginated via `paginateCursor`; accepts `resolveTarget` callback |
| `create` / `reply` | `(input: CreateCommentInput \| ReplyCommentInput, options?) => Promise<CommentWriteResult>` | Supports `spin`, mention ranges, pre-uploaded `photoId`/`videoId`, or `uploadAttachment` |
| `createAnonymous` | `(input: CreateAnonymousCommentInput, options?) => Promise<CommentWriteResult>` | Posts under explicit `anonymousActorId` using active authenticated cookies |
| `commentLivestream` | `(input: CommentLivestreamInput, options?) => Promise<CommentWriteResult>` | Supports `'quick' \| 'post'` mode and optional `pin: true` |
| `pinLivestreamComment` | `(input: PinLivestreamCommentInput, options?) => Promise<CommentWriteResult>` | Pins an existing `commentId` on `videoId` |
| `publishVideoComment` | `(input: PublishVideoCommentInput, options?) => Promise<CommentWriteResult>` | Finalizes an uploaded comment video asset |

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const page1 = await client.domains.comments.list({ postId: '99887766', maxPages: 2 });
const created = await client.domains.comments.create({
  postId: '99887766',
  message: 'Helpful breakdown!',
  photoId: '77665544',
});
const reply = await client.domains.comments.reply({
  postId: '99887766',
  commentId: created.commentId ?? '112233',
  message: 'Thanks for sharing!',
});
console.log(page1.items.length, reply.feedbackId);
```

---

## 6. `interactions` — Reactions, Reshares & Stories

Provides canonical reaction mapping (`REACTION_TYPE_IDS`), post/comment/reel reactions, reaction & reshare cursor pagination, wall/group/story sharing, and ephemeral story interactions.

| Method Group | Key Exports / Methods on `client.domains.interactions` | Notes |
| --- | --- | --- |
| Reactions | `reactToPost`, `reactToComment`, `reactToReel`, `listReactions` | Accepts `'like' \| 'love' \| 'wow' \| 'haha' \| 'sorry' \| 'anger' \| 'support' \| 'sad' \| 'angry' \| 'care' \| 'random'` |
| Reshares & scrape | `shareToWall`, `shareToGroup`, `shareToStory`, `listReshares`, `scrapeShareLink` | Accepts `ShareTargetResolver` to stay decoupled from `posts`/`media` |
| Stories | `replyToStory`, `reactToStory`, `markStorySeen`, `updateStoryPrivacy` | Uses `STORY_REACTION_EMOJIS` for lightweight story reactions |

```ts
import { createMetaGraph, interactions } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const likeReactionId = interactions.REACTION_TYPE_IDS.like;
const reacted = await client.domains.interactions.reactToPost({ targetId: '99887766', reaction: 'care' });
const shared = await client.domains.interactions.shareToGroup({
  groupId: '555444333',
  postId: '99887766',
  message: 'Worth reading',
});
await client.domains.interactions.reactToStory({ storyId: '445566', reaction: 'love' });
console.log(likeReactionId, reacted.reactionType, shared.postId);
```

---

## 7. `groups` — Discovery, Membership, Feeds & Moderation

Covers group lookup/slug resolution, joined/managed directory pagination, join/leave/question flows, scheduled & cross-group feeds, pending post/member moderation, and role invitations.

| Method Group | Key Exports / Methods on `client.domains.groups` | Notes |
| --- | --- | --- |
| Identifiers & info | `validateGroupIdentifier`, `normalizeGroupIdentifier`, `getGroupBasicInfo`, `getGroupAboutInfo`, `getGroupInfo` (`'BASIC' \| 'ADVANCE' \| 'ALL'`), `getGroupDiscussionContext` | Accepts numeric IDs, vanity slugs, or group URLs |
| Lists & search | `listGroupMembers`, `listJoinedGroups`, `listProfileGroups`, `listManagedGroups`, `listPendingGroupJoins`, `searchGroupsByKeyword`, `searchGroupsByLocation`, `listGroupSuggestions` | All directory listings are bounded cursor queries |
| Membership & setup | `joinGroup`, `leaveGroup`, `cancelPendingJoin`, `getMembershipQuestions`, `answerMembershipQuestions`, `inviteMembers`, `createGroup`, `updateSettings` | `joinGroup` automatically resolves numeric IDs when given a vanity slug or URL |
| Feed & moderation | `parseGroupFeedPage`, `listGroupFeed`, `listCrossGroupFeed`, `searchGroupPosts`, `scheduleGroupPost`, `listPendingGroupPosts`, `approvePendingPosts`, `approvePendingPost`, `declinePendingPosts`, `approvePostByAuthor`, `approveParticipant`, `declinePendingMember`, `approveAllPendingMembers`, `inviteGroupAdmin`, `inviteGroupModerator`, `acceptGroupRoleInvite` | `listPendingGroupPosts` caps `authorId`-filtered searches to `maxPages: 1` for accurate cursors |

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const joined = await client.domains.groups.joinGroup('engineering-guild');
const pending = await client.domains.groups.listPendingGroupPosts('555444333', { maxPages: 1 });
const firstPending = pending.items[0];
if (firstPending?.postId !== undefined && firstPending.authorId !== undefined) {
  await client.domains.groups.approvePendingPost('555444333', {
    postId: firstPending.postId,
    authorId: firstPending.authorId,
  });
}
console.log(joined.groupId, joined.state);
```

---

## 8. `pages` — Listings, Settings, Name Change & Admin Roles

Handles managed/switcher/ad/video page queries, creation/deletion/reactivation, REST + `ServerRedirect` page name updates, custom CTAs, actor switching (`switchTo`), and admin invitation/removal flows.

| Method Group | Key Exports / Methods on `client.domains.pages` | Notes |
| --- | --- | --- |
| Queries & insights | `listManaged`, `listSwitcher`, `search`, `listVideos`, `searchAds`, `listDeactivated`, `searchCategories`, `getBasicInfo`, `getAbout`, `getTimelineIntro`, `getTransparency`, `getBusinessInsight`, `getDashboardInsights` | `searchAds` queries public ad archive records with optional country/keyword filters |
| Lifecycle & settings | `create`, `delete`, `reactivate`, `changeName`, `updateCategory`, `updateAddress`, `updatePhone`, `updateEmail`, `updateCountryRestrictions`, `setCustomCta`, `updateSetting`, `removeCoverPhoto`, `deletePhoto`, `like`, `follow`, `inviteFriendsToLike`, `invitePostLikersToLike`, `switchTo` | `delete` verifies password re-auth first; `changeName` uses `WireProfile.paths.accountNameChange` and surfaces `twoFactorRequired` + `encryptedContext` |
| Admin roles | `getAdminPermissions`, `listAdminInvites`, `inviteAdmin`, `respondAdminInvite`, `removeAdmin` | `removeAdmin` supports direct `otpCode` or `MailInbox` OTP polling (`pollEmailOtp: true`) |

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const page = await client.domains.pages.create({ name: 'Acme Studio', categoryIds: ['2201'] });
const rename = await client.domains.pages.changeName({ newName: 'Acme Lab', pageId: page.pageId ?? '30001' });
const invite = await client.domains.pages.inviteAdmin({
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

| Method Group | Key Exports / Methods on `client.domains.friends` | Notes |
| --- | --- | --- |
| Read & search | `listFriends`, `searchFriendsByName`, `listPendingRequests`, `listSuggestions`, `listBirthdaysToday` | Returns deduplicated `PaginateCursorResult` lists (except `listBirthdaysToday` returning `FriendBirthdayEntry[]`) |
| Relationship actions | `sendRequest`, `acceptRequest`, `unfriend`, `unfollow`, `postBirthdayWish` | Rejects empty `{}` confirmation payloads; `postBirthdayWish` supports `spin` text options |

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const friends = await client.domains.friends.listFriends({ maxPages: 2, pageSize: 20 });
await client.domains.friends.sendRequest('10002', { acknowledgeWarning: true });
await client.domains.friends.postBirthdayWish({ targetUserId: '10002', message: '{Happy Birthday!|Best wishes!}', spin: true });
console.log(friends.items.length, friends.hasMore);
```

---

## 10. `business` — Scoped Tokens, Graph Client & Account Quality

Combines `BusinessTokenStore` (explicit `businessId`-scoped caching with `SingleFlight`), `BusinessGraphClient` (`bearer`/`query` auth + automatic single `forceRefresh: true` retry on codes `102`/`190`/`463`/`467`), bounded `summarizeAccountQuality`, and 22 Business Manager asset workflows.

| Surface | Key Exports / Methods on `client.domains.business` | Notes |
| --- | --- | --- |
| Token & Graph client | `tokenStore` (`BusinessTokenStore`), `graph` (`BusinessGraphClient`), `getToken`, `invalidateToken`, `summarizeQuality` (`summarizeAccountQuality`) | `BusinessTokenStore` requires explicit `businessId`; `graph.getAll` strips stale `access_token` on retry and guards `https:` first-party origins on `paging.next` |
| BM queries | `listBusinesses`, `getDetail`, `getInfo`, `getAccountQuality`, `loadOverview`, `listUserPagePermissions`, `listOwnedPages`, `listDisabledPages` | `summarizeQuality` computes deterministic 180-day appeal deadlines only when restricted or explicit deadline exists |
| Assets & BM ops | `claimPage`, `claimPages`, `removePage`, `removePages`, `assignPageToAgency`, `createAssetGroup`, `addPagesToAssetGroup`, `createAssetGroupWithPages`, `assignUserToAsset`, `reactivateProfile`, `renameBusiness`, `addBackupUser`, `createBusinessAccount`, `acceptInvitation` | `addPagesToAssetGroup` enforces `/^[A-Za-z0-9_-]{1,100}$/` against path traversal; `claimPage` supports optional `MailInbox` OTP polling |

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const tokenEntry = await client.domains.business.getToken({ scope: 'business', businessId: '991122' });
const overview = await client.domains.business.loadOverview('991122');
const quality = client.domains.business.summarizeQuality(overview.raw, Date.now(), '991122');

const graphData = await client.domains.business.graph.get('/991122/owned_pages', {
  businessId: '991122',
  authMode: 'query',
});
console.log(tokenEntry.scope, quality.status, quality.appealDaysRemaining, graphData);
```

---

## 11. `recovery` — Identity Lock & Verification State Machines

Detects checkpoint/lock states via neutral classification (`account_lock`, `identity_verification`, `scraping_warning`, `unknown`) and executes bounded finite-state workflows integrating `CaptchaSolver`, `PhoneVerifier`, `MailInbox`, and checkpoint media uploaders.

| Method / Symbol | Signature / Role on `client.domains.recovery` | Notes |
| --- | --- | --- |
| `detectFlow` | `(url: string, html?: string, customRules?: readonly RecoveryRule[]) => RecoveryDetectionResult` | Inspects URL rules and bounded HTML hints; extracts optional initial `stepToken` |
| `extractStepToken` | `(htmlOrPayload: string) => string \| undefined` | Linear regexes capped at `512_000` chars to avoid catastrophic backtracking |
| `runIdentityFlow` | `(input: RunIdentityFlowInput, options?) => Promise<IdentityFlowResult>` | FSM across `STEPPER_CONFIRMATION` -> `ANTI_SCRIPTING_STEP` -> `CaptchaSolver`/birthday/`MailInbox` OTP/SMS halt -> `CONTACT_POINT_REVIEW` -> `CHANGE_PASSWORD` -> `OUTRO`; validates `recoveryUrl` origin against `profile.origins.{web,mobileWeb}` and integer birthday bounds |
| `runVerificationFlow` | `(input: RunVerificationFlowInput, options?) => Promise<VerificationFlowResult>` | Bounded FSM across `PROCEED`, `CaptchaSolver`, `PhoneVerifier` (releases prior allocation before reallocation and always releases in `finally`), and `uploadCheckpointPhoto` / `uploadCheckpointMedia`; halts cleanly as `'requires_manual_selfie'` on video/ID-document upload screens |

```ts
import { createMetaGraph } from 'metagraph';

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

const detection = client.domains.recovery.detectFlow('https://your-host.example/checkpoint/appeal/');
if (detection.flow === 'identity_verification') {
  const res = await client.domains.recovery.runVerificationFlow({
    uploadCheckpointPhoto: async (path) => (await client.domains.media.uploadCheckpointMedia({ filePath: path })).handle,
    imagePath: './portrait.jpg',
  });
  console.log(res.status, res.reason); // e.g., 'awaiting_review' | 'requires_manual_selfie'
}
```

---

## 12. `livestream` — Broadcast Lifecycle, Heartbeats & Lazy RTMP

Coordinates broadcast creation, pre-live readiness polling, metadata/link updates, view heartbeats via `HttpTransport`, and optional RTMP FFmpeg ingest streaming.

| Method Group | Key Exports / Methods on `client.domains.livestream` | Notes |
| --- | --- | --- |
| Broadcast lifecycle | `create`, `ready`, `status`, `editTitle`, `editMetadata`, `attachFeaturedLink`, `end` | `create` supports personal `privacyBaseState` or group/target `to_id` audience |
| View heartbeats | `sendViewHeartbeat` | Uses `ctx.http.requestRaw` + `WireProfile.paths.liveViewHeartbeat` for token bootstrap (`token` omitted) & active view ticks |
| Lazy RTMP streamer | `startRtmpStream`, `stopStream` (plus `validateRtmpTarget`, `redactRtmpUrl`) | Lazily `import()`s optional `fluent-ffmpeg` and `ffmpeg-static` only when streaming starts (`MetaGraphError('validation')` if absent), accepts DI `ffmpegFactory`/`loadPeers`, scrubs stream keys from all logs via `redactRtmpUrl`, and stops via `'q\n'` stdin + unref'd `SIGKILL` grace fallback |
| Session orchestrator | `startBroadcastSession` | Validates `inputPath`/`rtmpUrl` upfront, readies & edits metadata/link, links `handle.done` errors to abort polling cleanly, and guarantees `stopStream` cleanup in `finally` |

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({ session: { cookies: 'session_uid=10001; session_secret=abc' } });

const created = await client.domains.livestream.create({
  title: 'Release Demo',
  privacyBaseState: 'EVERYONE',
});

// Send initial view-heartbeat bootstrap token request
const hb = await client.domains.livestream.sendViewHeartbeat({ videoId: created.videoId });
console.log(created.rtmpIngestUrl, hb.token);

// Full managed session (requires optional fluent-ffmpeg + ffmpeg-static peers or injected ffmpegFactory)
const summary = await client.domains.livestream.startBroadcastSession({
  videoId: created.videoId,
  rtmpUrl: created.rtmpIngestUrl,
  inputPath: './broadcast.mp4',
  durationSeconds: 300,
});
console.log(summary.startedLive, summary.finalStatus);
```

---

[Back to Documentation Index](README.md) &middot; [API Reference](api-reference.md)
