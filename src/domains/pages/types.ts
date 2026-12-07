import type { DomainCallOptions } from '../_shared/context.js';
import type { SwitchActorOptions, SwitchActorResult } from '../account/types.js';

export type { SwitchActorOptions, SwitchActorResult };

/** Shared bounded cursor-pagination parameters for `pages` listing operations. */
export interface PageCursorInput {
  readonly cursor?: string;
  readonly count?: number;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly delayMs?: number;
}

/** Normalized page summary returned by managed/switcher/search/deactivated listings. */
export interface PageSummary {
  readonly id: string;
  readonly name?: string;
  readonly url?: string;
  readonly avatarUrl?: string;
  readonly category?: string;
  readonly delegatePageId?: string;
  readonly isVerified?: boolean;
  readonly followerCount?: number;
  readonly likeCount?: number;
  readonly raw: unknown;
}

/** Normalized video entry returned by `listPageVideos`. */
export interface PageVideoItem {
  readonly id: string;
  readonly title?: string;
  readonly url?: string;
  readonly durationSeconds?: number;
  readonly createdTime?: number;
  readonly raw: unknown;
}

/** Filter parameters for `searchPageAds`. */
export interface PageAdSearchFilter {
  readonly keyword?: string;
  readonly pageIds?: readonly string[];
  readonly countries?: readonly string[];
  readonly activeStatus?: string;
  readonly mediaType?: string;
  readonly adType?: string;
  readonly sessionId?: string;
}

/** Normalized ad archive record returned by `searchPageAds`. */
export interface PageAdItem {
  readonly id: string;
  readonly adArchiveId: string;
  readonly pageId?: string;
  readonly pageName?: string;
  readonly isActive?: boolean;
  readonly raw: unknown;
}

/** Category suggestion entry returned by `searchPageCategories`. */
export interface PageCategoryItem {
  readonly id: string;
  readonly name: string;
  readonly raw: unknown;
}

/** Basic header/profile summary returned by `getPageBasicInfo`. */
export interface PageBasicInfo {
  readonly id: string;
  readonly name?: string;
  readonly url?: string;
  readonly category?: string;
  readonly followerCount?: number;
  readonly likeCount?: number;
  readonly raw: unknown;
}

/** Optional section tokens accepted by `getPageAbout`. */
export interface PageAboutOptions {
  readonly collectionToken?: string;
  readonly appSectionToken?: string;
}

/** Optional query qualifiers accepted by `getPageBusinessInsight`. */
export interface PageBusinessInsightOptions {
  readonly timeframe?: string;
  readonly time?: string;
  readonly preset?: string;
}

/** Input payload for `createPage`. */
export interface CreatePageInput {
  readonly name: string;
  readonly categories?: readonly string[];
  readonly categoryIds?: readonly string[];
  readonly bio?: string;
}

/** Result returned by `createPage`. */
export interface CreatePageResult {
  readonly pageId?: string;
  readonly additionalProfileId?: string;
  readonly name: string;
  readonly raw: unknown;
}

/** Input payload for `deletePage` (re-auth followed by deletion). */
export interface DeletePageInput {
  readonly pageId: string;
  readonly password: string;
  readonly reason?: string;
}

/** Input payload for `changePageName`. */
export interface ChangePageNameInput {
  readonly newName: string;
  readonly password?: string;
  readonly twoFactorCode?: string;
  readonly encryptedContext?: string;
  readonly pageId?: string;
}

/** Result returned by `changePageName`. */
export interface ChangePageNameResult {
  readonly success: boolean;
  readonly twoFactorRequired: boolean;
  readonly encryptedContext?: string;
  readonly message?: string;
  readonly raw: unknown;
}

/** Address fields accepted by `updatePageAddress`. */
export interface PageAddressInput {
  readonly pageId: string;
  readonly street?: string;
  readonly city?: string;
  readonly cityId?: string;
  readonly zip?: string;
}

/** Phone contact fields accepted by `updatePagePhone`. */
export interface PagePhoneInput {
  readonly pageId: string;
  readonly phoneNumber: string;
  readonly countryCode?: string;
  readonly isMessagingEnabled?: boolean;
}

/** Country visibility restriction payload accepted by `updatePageCountryRestrictions`. */
export interface PageCountryRestrictionInput {
  readonly pageId: string;
  readonly countries: readonly string[];
  readonly mode: 'WHITELIST' | 'BLACKLIST';
}

/** Custom CTA button configuration accepted by `setPageCustomCta`. */
export interface PageCustomCtaInput {
  readonly pageId: string;
  readonly ctaType: string;
  readonly destinationValue?: string;
  readonly label?: string;
}

/** Key/value page setting update accepted by `updatePageSetting`. */
export interface PageSettingInput {
  readonly pageId: string;
  readonly settingKey: string;
  readonly settingValue: string | boolean | number;
}

/** Generic page mutation outcome envelope. */
export interface PageMutationResult {
  readonly success: boolean;
  readonly id?: string;
  readonly raw: unknown;
}

/** Supported page admin invitation modes. */
export type PageAdminRoleType = 'FULL_CONTROL' | 'PARTIAL_ACCESS';

/** Input payload for `inviteAdmin`. */
export interface InvitePageAdminInput {
  readonly pageId: string;
  readonly targetUserId: string;
  readonly password: string;
  readonly roleType?: PageAdminRoleType;
  readonly permissions?: readonly string[];
  readonly twoFactorCode?: string;
}

/** Result returned by `inviteAdmin`. */
export interface PageAdminInviteResult {
  readonly invited: boolean;
  readonly twoFactorRequired: boolean;
  readonly encryptedContext?: string;
  readonly raw: unknown;
}

/** Input payload for `respondAdminInvite`. */
export interface RespondPageAdminInviteInput {
  readonly inviteId: string;
  readonly accept: boolean;
  readonly pageId?: string;
}

/** Input payload for `removeAdmin`. */
export interface RemovePageAdminInput {
  readonly pageId: string;
  readonly adminId: string;
  readonly password: string;
  readonly pollEmailOtp?: boolean;
  readonly otpCode?: string;
  readonly pollIntervalMs?: number;
  readonly maxPolls?: number;
}

/** Admin member summary returned by `getAdminPermissions`. */
export interface PageAdminEntry {
  readonly id: string;
  readonly name?: string;
  readonly role?: string;
  readonly permissions: readonly string[];
  readonly raw: unknown;
}

/** Pending admin invitation summary returned by `listAdminInvites`. */
export interface PageAdminInviteEntry {
  readonly inviteId: string;
  readonly pageId?: string;
  readonly pageName?: string;
  readonly inviterName?: string;
  readonly raw: unknown;
}

/** Options accepted by `switchToPage` (aliased to `SwitchActorOptions`). */
export type SwitchToPageOptions = SwitchActorOptions & DomainCallOptions;
