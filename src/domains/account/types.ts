import type { DomainCallOptions } from '../_shared/context.js';

/** Canonical profile route path suffixes used for bulk route token resolution. */
export const PROFILE_ROUTE_PATHS = {
  ABOUT_OVERVIEW: 'about_overview',
  ABOUT_BASIC_INFO: 'about_basic_info',
  ABOUT_CONTACT_INFO: 'about_contact_info',
  ABOUT_PROFILE_TRANSPARENCY: 'about_profile_transparency',
  ABOUT_DETAILS: 'about_details',
  ABOUT_PLACES_LIVED: 'about_places_lived',
  ABOUT_WORK_EDUCATION: 'about_work_education',
  ABOUT_PRIVACY_LEGAL: 'about_privacy_legal',
  ABOUT_FAMILY_AND_RELATIONSHIPS: 'about_family_and_relationships',
  ABOUT_LIFE_EVENTS: 'about_life_events',
  DIRECTORY_INTRO: 'directory_intro',
  DIRECTORY_CATEGORY: 'directory_category',
  DIRECTORY_BASIC_INFO: 'directory_basic_info',
  DIRECTORY_CONTACT_INFO: 'directory_contact_info',
  DIRECTORY_PERSONAL_DETAILS: 'directory_personal_details',
  DIRECTORY_EDUCATION: 'directory_education',
  DIRECTORY_WORK: 'directory_work',
  DIRECTORY_NAMES: 'directory_names',
  DIRECTORY_LINKS: 'directory_links',
  DIRECTORY_COMMUNITIES: 'directory_communities',
  DIRECTORY_OFFERS: 'directory_offers',
  DIRECTORY_SPECIALTIES: 'directory_specialties',
  DIRECTORY_PRIVACY_AND_LEGAL_INFO: 'directory_privacy_and_legal_info',
} as const;

/** Profile route identifier supported by `getProfileAboutSection` and `getProfileInfoSections`. */
export type ProfileRouteType = keyof typeof PROFILE_ROUTE_PATHS;

/** Route tokens resolved from bulk route definitions. */
export interface RouteTokenEntry {
  readonly rawSectionToken: string;
  readonly collectionToken: string;
  readonly sectionToken: string;
}

/** Collection categories supported by profile collection token lookups. */
export type ProfileCollectionKind = 'reels' | 'groups' | 'followers' | 'friends' | 'following' | 'basic_info' | 'photos';

/** Text + optional entity ID reference parsed from profile about fields. */
export interface EntityReference {
  readonly text: string | null;
  readonly id: string | null;
}

/** Normalized profile header summary returned by `getProfileHeader`. */
export interface ProfileHeaderInfo {
  readonly id: string;
  readonly name?: string;
  readonly url?: string;
  readonly avatarUrl?: string;
  readonly coverUrl?: string;
  readonly raw: unknown;
}

/** Normalized hovercard summary returned by `getProfileHovercard`. */
export interface ProfileHovercardInfo {
  readonly id: string;
  readonly name?: string;
  readonly isPage: boolean;
  readonly raw: unknown;
}

/** Parsed contact information section. */
export interface ProfileContactSection {
  readonly phoneNumber: string | null;
  readonly emailAddress: string | null;
  readonly chatUrl: string | null;
  readonly chatNumber: string | null;
}

/** Parsed intro section. */
export interface ProfileIntroSection {
  readonly bio: string | null;
}

/** Parsed basic business info section. */
export interface ProfileBasicSection {
  readonly businessAddress: string | null;
  readonly businessHours: string | null;
}

/** Parsed external website links section. */
export interface ProfileLinksSection {
  readonly websites: readonly (string | null)[] | null;
}

/** Parsed personal details section. */
export interface ProfilePersonalDetailsSection {
  readonly location: EntityReference | null;
  readonly hometown: EntityReference | null;
  readonly birthday: string | null;
  readonly gender: string | null;
}

/** Parsed work history section. */
export interface ProfileWorkSection {
  readonly works: readonly EntityReference[];
}

/** Parsed education history section. */
export interface ProfileEducationSection {
  readonly university: EntityReference | null;
  readonly highSchool: EntityReference | null;
}

/** Parsed multi-section response returned by `getProfileInfoSections`. */
export interface ProfileInfoSectionsResult {
  DIRECTORY_CONTACT_INFO?: ProfileContactSection | null;
  DIRECTORY_INTRO?: ProfileIntroSection | null;
  DIRECTORY_BASIC_INFO?: ProfileBasicSection | null;
  DIRECTORY_LINKS?: ProfileLinksSection | null;
  DIRECTORY_PERSONAL_DETAILS?: ProfilePersonalDetailsSection | null;
  DIRECTORY_WORK?: ProfileWorkSection | null;
  DIRECTORY_EDUCATION?: ProfileEducationSection | null;
  readonly [route: string]: unknown;
}

/** Combined profile overview summary returned by `getProfileOverview`. */
export interface ProfileOverviewResult {
  readonly header: ProfileHeaderInfo;
  readonly overviewSection?: unknown;
  readonly basicInfoSection?: unknown;
}

/** Visibility state values accepted by profile and post privacy updates. */
export type PrivacyState = 'EVERYONE' | 'FRIENDS' | 'SELF';

/** Input payload for `updateProfileName` and `validateProfileName`. */
export interface UpdateNameInput {
  readonly firstName: string;
  readonly middleName?: string;
  readonly lastName: string;
  readonly fullName?: string;
  readonly skipValidation?: boolean;
}

/** Input payload for `updateProfileAvatar`. */
export interface UpdateAvatarInput {
  readonly photoId: string;
  readonly privacy?: PrivacyState;
  readonly isPage?: boolean;
}

/** Input payload for `updateProfileCover`. */
export interface UpdateCoverInput {
  readonly photoId: string;
  readonly focus?: { readonly x: number; readonly y: number };
}

/** Uniform result returned by account mutation operations. */
export interface MutationOutcome {
  readonly success: boolean;
  readonly data?: unknown;
  readonly raw?: unknown;
}

/** Options controlling `getBulkRouteTokens`. */
export interface BulkRouteTokenOptions extends DomainCallOptions {
  readonly channel?: 'web' | 'business';
  readonly routingNamespace?: string;
}

/** Authenticated device login session metadata returned by `listDeviceSessions`. */
export interface DeviceSession {
  readonly id: string;
  readonly name?: string;
  readonly location?: string;
  readonly active?: boolean;
  readonly raw: unknown;
}

/** Outcome of `rotateTwoFactorSecret`. */
export interface TwoFactorRotationResult {
  readonly success: boolean;
  readonly secret?: string;
  readonly reason?: string;
}

/** Parsed two-step verification challenge details. */
export interface TwoStepChallengeInfo {
  readonly method: string | null;
  readonly maskedContact?: string;
  readonly encryptedContext?: string;
  readonly raw?: unknown;
}

/** Options for `changePassword`. */
export interface ChangePasswordOptions extends DomainCallOptions {
  readonly oldPassword: string;
  readonly newPassword: string;
  readonly codeTimeoutMs?: number;
}

/** Options for `updatePrivacySetting`. */
export interface ChangePrivacyOptions extends DomainCallOptions {
  readonly state: string;
  readonly type: string;
  readonly scope: string;
  readonly contextMode?: 'settings' | 'cascade';
}

/** Contact point entry returned by `listContactPoints`. */
export interface ContactPoint {
  readonly contactPointType: string;
  readonly normalizedContactPoint: string;
  readonly verified?: boolean;
  readonly raw: unknown;
}

/** Options for `removeUnusedEmails`. */
export interface RemoveUnusedContactsOptions extends DomainCallOptions {
  readonly keepEmail: string;
  readonly password?: string;
  readonly allowedEmailDomains?: readonly string[];
}

/** Summary returned by `removeUnusedEmails`. */
export interface RemoveContactsSummary {
  readonly deleted: readonly string[];
  readonly skippedUnsupported: readonly string[];
  readonly failed: readonly string[];
}

/** Hub typeahead candidate returned by `searchProfileHubs`. */
export interface HubEntry {
  readonly id: string;
  readonly name: string;
}

/** Options for `updateWorkExperience`. */
export interface UpdateWorkOptions extends DomainCallOptions {
  readonly employerId?: string;
  readonly positionId?: string;
  readonly positionName?: string;
  readonly description?: string;
  readonly locationId?: string;
  readonly isCurrent?: boolean;
}

/** Options for `updateEducationExperience`. */
export interface UpdateEducationOptions extends DomainCallOptions {
  readonly schoolId?: string;
  readonly schoolName?: string;
  readonly schoolType?: 'hs' | 'college';
  readonly degreeName?: string;
  readonly description?: string;
  readonly hasGraduated?: boolean;
}

/** Options for `switchActor`. */
export interface SwitchActorOptions extends DomainCallOptions {
  readonly targetActorId: string;
  readonly referrer?: string;
  /** Optional caller-supplied registry operation key overriding `'account.switchProfile'`. */
  readonly operationKey?: string;
  readonly useRestFallback?: boolean;
  readonly useBrowserFallback?: boolean;
}

/** Outcome returned by `switchActor`. */
export interface SwitchActorResult {
  readonly switched: boolean;
  readonly activeActorId: string;
  readonly method: 'already_active' | 'graphql' | 'rest' | 'browser_navigation';
}

/** Shared bounded cursor-pagination options for account scan functions. */
export interface ScanPaginationOptions extends DomainCallOptions {
  readonly cursor?: string;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly delayMs?: number;
  readonly search?: string;
  readonly collectionToken?: string;
}

/** Owned page record returned by `listOwnedPages`. */
export interface OwnedPageEntry {
  readonly pageId: string;
  readonly name: string;
  readonly avatarUrl?: string;
  readonly delegatePageId?: string;
  readonly raw: unknown;
}

/** Profile photo summary returned by `listProfilePhotos`. */
export interface ProfileImageEntry {
  readonly id: string;
  readonly uri: string;
}

/** Basic friend entry returned by `listAccountFriends`. */
export interface BasicFriendEntry {
  readonly id: string;
  readonly name: string;
  readonly url?: string;
  readonly raw: unknown;
}

/** Entity resolution result returned by `resolveEntityIdFromUrl`. */
export interface ResolvedEntityResult {
  readonly id: string;
  readonly source: 'direct_url' | 'redirect' | 'graphql';
  readonly resolvedUrl: string;
}
