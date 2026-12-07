import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import type { PaginateCursorResult } from '../_shared/pagination.js';
import { switchActor } from './actor-switch.js';
import { deleteContactPoint, listContactPoints, removeUnusedEmails } from './contact.js';
import {
  encodeAppCollectionToken,
  encodeAppSectionToken,
  getBulkRouteTokens,
  getProfileAboutSection,
  getProfileBirthday,
  getProfileCreationDate,
  getProfileFriendCount,
  getProfileHeader,
  getProfileHovercard,
  getProfileInfoSections,
  getProfileOverview,
  getRouteLink,
  resolveActorId,
  setProfileLock,
  updateProfileAddress,
  updateProfileAvatar,
  updateProfileBio,
  updateProfileCover,
  updateProfileGender,
  updateProfileName,
  updateProfileWebsite,
  validateProfileName,
} from './profile.js';
import {
  getCollectionToken,
  getPostIdFromUrl,
  listAccountFriends,
  listOwnedPages,
  listProfileFollowers,
  listProfileFollowing,
  listProfileFriends,
  listProfilePhotos,
  resolveEntityIdFromUrl,
  resolveRedirectUrl,
  searchProfiles,
} from './scan.js';
import {
  changePassword,
  getTwoStepVerificationOptions,
  isSecurityChangeBlocked,
  listDeviceSessions,
  logoutDevices,
  reauthenticatePassword,
  rotateTwoFactorSecret,
  updatePostPrivacy,
  updatePrivacySetting,
  updatePrivacyToggle,
  verifyTwoStepChallenge,
} from './security.js';
import {
  searchProfileHubs,
  updateEducationExperience,
  updateLanguageLocale,
  updateWorkExperience,
} from './settings.js';
import type {
  BasicFriendEntry,
  BulkRouteTokenOptions,
  ChangePasswordOptions,
  ChangePrivacyOptions,
  ContactPoint,
  DeviceSession,
  HubEntry,
  MutationOutcome,
  OwnedPageEntry,
  PrivacyState,
  ProfileCollectionKind,
  ProfileHeaderInfo,
  ProfileHovercardInfo,
  ProfileImageEntry,
  ProfileInfoSectionsResult,
  ProfileOverviewResult,
  ProfileRouteType,
  RemoveContactsSummary,
  RemoveUnusedContactsOptions,
  ResolvedEntityResult,
  RouteTokenEntry,
  ScanPaginationOptions,
  SwitchActorOptions,
  SwitchActorResult,
  TwoFactorRotationResult,
  TwoStepChallengeInfo,
  UpdateAvatarInput,
  UpdateCoverInput,
  UpdateEducationOptions,
  UpdateNameInput,
  UpdateWorkOptions,
} from './types.js';

export * from './types.js';
export * from './profile.js';
export * from './security.js';
export * from './contact.js';
export * from './settings.js';
export * from './actor-switch.js';
export * from './scan.js';

/** Bound account domain facade exposed on `MetaGraphClient.domains.account`. */
export interface AccountDomain {
  encodeAppCollectionToken: typeof encodeAppCollectionToken;
  encodeAppSectionToken: typeof encodeAppSectionToken;
  getRouteLink: typeof getRouteLink;
  resolveActorId(options?: DomainCallOptions): string;
  getBulkRouteTokens(links: readonly string[], options?: BulkRouteTokenOptions): Promise<Record<string, RouteTokenEntry>>;
  getProfileHeader(uid: string, options?: DomainCallOptions): Promise<ProfileHeaderInfo>;
  getProfileHovercard(uid: string, options?: DomainCallOptions): Promise<ProfileHovercardInfo>;
  getProfileAboutSection(uid: string, routeType: ProfileRouteType, options?: BulkRouteTokenOptions): Promise<unknown>;
  getProfileInfoSections(uid: string, routeTypes: readonly ProfileRouteType[], options?: BulkRouteTokenOptions): Promise<ProfileInfoSectionsResult>;
  getProfileOverview(uid: string, options?: BulkRouteTokenOptions & { readonly includeOverview?: boolean; readonly includeBasicInfo?: boolean }): Promise<ProfileOverviewResult>;
  getProfileBirthday(uid: string, options?: BulkRouteTokenOptions): Promise<string>;
  getProfileFriendCount(uid: string, options?: DomainCallOptions): Promise<{ readonly text: string | undefined; readonly count: number }>;
  getProfileCreationDate(pageId: string, options?: DomainCallOptions): Promise<number | null>;
  validateProfileName(input: UpdateNameInput, options?: DomainCallOptions): Promise<MutationOutcome>;
  updateProfileName(input: UpdateNameInput, options?: DomainCallOptions): Promise<MutationOutcome>;
  updateProfileBio(bio: string, options?: DomainCallOptions): Promise<MutationOutcome>;
  updateProfileAvatar(input: UpdateAvatarInput, options?: DomainCallOptions): Promise<MutationOutcome>;
  updateProfileCover(input: UpdateCoverInput, options?: DomainCallOptions): Promise<MutationOutcome>;
  updateProfileGender(gender: string, options?: DomainCallOptions): Promise<MutationOutcome>;
  updateProfileWebsite(website: string, options?: DomainCallOptions): Promise<MutationOutcome>;
  updateProfileAddress(cityQueryOrId: string, options?: DomainCallOptions): Promise<MutationOutcome>;
  setProfileLock(enable: boolean, options?: DomainCallOptions): Promise<MutationOutcome>;
  reauthenticatePassword(password: string, options?: DomainCallOptions): Promise<MutationOutcome>;
  getTwoStepVerificationOptions(encryptedContext: string, options?: DomainCallOptions): Promise<TwoStepChallengeInfo>;
  verifyTwoStepChallenge(challenge: TwoStepChallengeInfo, options?: DomainCallOptions & { readonly twoFactorSecret?: string; readonly codeTimeoutMs?: number }): Promise<boolean>;
  isSecurityChangeBlocked(options?: DomainCallOptions): Promise<boolean>;
  changePassword(options: ChangePasswordOptions): Promise<MutationOutcome>;
  listDeviceSessions(options?: DomainCallOptions): Promise<DeviceSession[]>;
  logoutDevices(sessionIds?: readonly string[], options?: DomainCallOptions & { readonly logoutAll?: boolean }): Promise<MutationOutcome>;
  rotateTwoFactorSecret(options?: DomainCallOptions & { readonly force?: boolean; readonly codeTimeoutMs?: number }): Promise<TwoFactorRotationResult>;
  updatePrivacyToggle(nodeId: string, value: boolean, options?: DomainCallOptions): Promise<MutationOutcome>;
  updatePrivacySetting(options: ChangePrivacyOptions): Promise<MutationOutcome>;
  updatePostPrivacy(storyId: string, state: PrivacyState, options?: DomainCallOptions): Promise<MutationOutcome>;
  listContactPoints(options?: DomainCallOptions): Promise<ContactPoint[]>;
  deleteContactPoint(contactPoint: string, options?: DomainCallOptions & { readonly contactPointType?: 'EMAIL' | 'PHONE_NUMBER'; readonly password?: string }): Promise<MutationOutcome>;
  removeUnusedEmails(options: RemoveUnusedContactsOptions): Promise<RemoveContactsSummary>;
  searchProfileHubs(section: 'WORK_HISTORY' | 'HIGH_SCHOOL' | 'COLLEGE', query: string, options?: DomainCallOptions): Promise<HubEntry[]>;
  updateWorkExperience(employerQuery: string, options?: UpdateWorkOptions): Promise<MutationOutcome>;
  updateEducationExperience(schoolQuery: string, options?: UpdateEducationOptions): Promise<MutationOutcome>;
  updateLanguageLocale(locale: string, options?: DomainCallOptions): Promise<boolean>;
  switchActor(options: SwitchActorOptions): Promise<SwitchActorResult>;
  getCollectionToken(uid: string, kind: ProfileCollectionKind, options?: BulkRouteTokenOptions): Promise<string | undefined>;
  searchProfiles(keyword: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>>;
  listProfileFollowers(uid: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>>;
  listProfileFollowing(uid: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>>;
  listProfileFriends(uid: string, search?: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>>;
  listProfilePhotos(uid: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<ProfileImageEntry>>;
  listOwnedPages(options?: ScanPaginationOptions): Promise<PaginateCursorResult<OwnedPageEntry>>;
  listAccountFriends(uid?: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<BasicFriendEntry>>;
  resolveRedirectUrl(url: string, options?: { readonly maxHops?: number; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<string>;
  resolveEntityIdFromUrl(link: string, options?: DomainCallOptions): Promise<ResolvedEntityResult>;
  getPostIdFromUrl(url: string, options?: DomainCallOptions): Promise<string | null>;
}

/** Creates a `DomainContext`-bound `AccountDomain` instance. */
export function createAccountDomain(ctx: DomainContext): AccountDomain {
  return {
    encodeAppCollectionToken,
    encodeAppSectionToken,
    getRouteLink,
    resolveActorId: (options) => resolveActorId(ctx, options),
    getBulkRouteTokens: (links, options) => getBulkRouteTokens(ctx, links, options),
    getProfileHeader: (uid, options) => getProfileHeader(ctx, uid, options),
    getProfileHovercard: (uid, options) => getProfileHovercard(ctx, uid, options),
    getProfileAboutSection: (uid, routeType, options) => getProfileAboutSection(ctx, uid, routeType, options),
    getProfileInfoSections: (uid, routeTypes, options) => getProfileInfoSections(ctx, uid, routeTypes, options),
    getProfileOverview: (uid, options) => getProfileOverview(ctx, uid, options),
    getProfileBirthday: (uid, options) => getProfileBirthday(ctx, uid, options),
    getProfileFriendCount: (uid, options) => getProfileFriendCount(ctx, uid, options),
    getProfileCreationDate: (pageId, options) => getProfileCreationDate(ctx, pageId, options),
    validateProfileName: (input, options) => validateProfileName(ctx, input, options),
    updateProfileName: (input, options) => updateProfileName(ctx, input, options),
    updateProfileBio: (bio, options) => updateProfileBio(ctx, bio, options),
    updateProfileAvatar: (input, options) => updateProfileAvatar(ctx, input, options),
    updateProfileCover: (input, options) => updateProfileCover(ctx, input, options),
    updateProfileGender: (gender, options) => updateProfileGender(ctx, gender, options),
    updateProfileWebsite: (website, options) => updateProfileWebsite(ctx, website, options),
    updateProfileAddress: (cityQueryOrId, options) => updateProfileAddress(ctx, cityQueryOrId, options),
    setProfileLock: (enable, options) => setProfileLock(ctx, enable, options),
    reauthenticatePassword: (password, options) => reauthenticatePassword(ctx, password, options),
    getTwoStepVerificationOptions: (encryptedContext, options) => getTwoStepVerificationOptions(ctx, encryptedContext, options),
    verifyTwoStepChallenge: (challenge, options) => verifyTwoStepChallenge(ctx, challenge, options),
    isSecurityChangeBlocked: (options) => isSecurityChangeBlocked(ctx, options),
    changePassword: (options) => changePassword(ctx, options),
    listDeviceSessions: (options) => listDeviceSessions(ctx, options),
    logoutDevices: (sessionIds, options) => logoutDevices(ctx, sessionIds, options),
    rotateTwoFactorSecret: (options) => rotateTwoFactorSecret(ctx, options),
    updatePrivacyToggle: (nodeId, value, options) => updatePrivacyToggle(ctx, nodeId, value, options),
    updatePrivacySetting: (options) => updatePrivacySetting(ctx, options),
    updatePostPrivacy: (storyId, state, options) => updatePostPrivacy(ctx, storyId, state, options),
    listContactPoints: (options) => listContactPoints(ctx, options),
    deleteContactPoint: (contactPoint, options) => deleteContactPoint(ctx, contactPoint, options),
    removeUnusedEmails: (options) => removeUnusedEmails(ctx, options),
    searchProfileHubs: (section, query, options) => searchProfileHubs(ctx, section, query, options),
    updateWorkExperience: (employerQuery, options) => updateWorkExperience(ctx, employerQuery, options),
    updateEducationExperience: (schoolQuery, options) => updateEducationExperience(ctx, schoolQuery, options),
    updateLanguageLocale: (locale, options) => updateLanguageLocale(ctx, locale, options),
    switchActor: (options) => switchActor(ctx, options),
    getCollectionToken: (uid, kind, options) => getCollectionToken(ctx, uid, kind, options),
    searchProfiles: (keyword, options) => searchProfiles(ctx, keyword, options),
    listProfileFollowers: (uid, options) => listProfileFollowers(ctx, uid, options),
    listProfileFollowing: (uid, options) => listProfileFollowing(ctx, uid, options),
    listProfileFriends: (uid, search, options) => listProfileFriends(ctx, uid, search, options),
    listProfilePhotos: (uid, options) => listProfilePhotos(ctx, uid, options),
    listOwnedPages: (options) => listOwnedPages(ctx, options),
    listAccountFriends: (uid, options) => listAccountFriends(ctx, uid, options),
    resolveRedirectUrl: (url, options) => resolveRedirectUrl(ctx, url, options),
    resolveEntityIdFromUrl: (link, options) => resolveEntityIdFromUrl(ctx, link, options),
    getPostIdFromUrl: (url, options) => getPostIdFromUrl(ctx, url, options),
  };
}
