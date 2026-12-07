import type { WireProfile } from '../core/protocol/wire-profile.js';
import type { PageCookie } from '../core/session/cookie-jar.js';
import type { PageDriver } from '../core/transport/contracts.js';
import type { TotpOptions } from '../core/utils/totp.js';
import type { DomainCallOptions } from '../domains/_shared/context.js';
import type { PaginateCursorResult } from '../domains/_shared/pagination.js';
import type {
  AccountDomain,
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
  ProfileHeaderInfo,
  ProfileHovercardInfo,
  ProfileImageEntry,
  ProfileInfoSectionsResult,
  ProfileOverviewResult,
  ProfileRouteType,
  RemoveContactsSummary,
  RemoveUnusedContactsOptions,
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
} from '../domains/account/index.js';
import type {
  ApplyCookiesOptions,
  AuthDomain,
  CheckpointDetectionResult,
  CheckpointPatternRule,
  CheckLiveUidsOptions,
  GetCookieStringOptions,
  LiveCheckResult,
  LoginFlowOptions,
  LoginResult,
  ParseCookieStringOptions,
  SessionAuthCheckOptions,
  TotpGenerationResult,
  VerifyScrapingWarningResult,
} from '../domains/auth/index.js';

function buildLogoutAllOptions(options?: DomainCallOptions): DomainCallOptions & { readonly logoutAll: true } {
  if (typeof options !== 'object' || options === null) return { logoutAll: true };
  return {
    ...(options.actorId !== undefined ? { actorId: options.actorId } : {}),
    ...(options.expectedActorId !== undefined ? { expectedActorId: options.expectedActorId } : {}),
    ...(options.anonymous !== undefined ? { anonymous: options.anonymous } : {}),
    ...(options.transport !== undefined ? { transport: options.transport } : {}),
    ...(options.businessId !== undefined ? { businessId: options.businessId } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    logoutAll: true,
  };
}

/** Familiar authentication, cookie, checkpoint, and 2FA API wrapper over `AuthDomain`. */
export class AuthApi {
  readonly #auth: AuthDomain;
  public constructor(auth: AuthDomain) { this.#auth = auth; }

  public startLogin(options?: LoginFlowOptions): Promise<LoginResult> {
    return this.#auth.startLogin(options);
  }
  public loginWithCookies(options?: LoginFlowOptions): Promise<LoginResult> {
    return this.#auth.loginWithCookies(options);
  }
  public loginWithCredentials(options?: LoginFlowOptions): Promise<LoginResult> {
    return this.#auth.loginWithCredentials(options);
  }
  public isLoggedIn(page: PageDriver, options?: SessionAuthCheckOptions): Promise<boolean> {
    return this.#auth.isSessionAuthenticated(page, options);
  }
  public checkLiveUid(uid: string, options?: CheckLiveUidsOptions): Promise<LiveCheckResult> {
    return this.#auth.checkLiveUid(uid, options);
  }
  public checkLiveUids(uids: readonly string[], options?: CheckLiveUidsOptions): Promise<LiveCheckResult[]> {
    return this.#auth.checkLiveUids(uids, options);
  }
  public verifyScrapingWarning(options?: DomainCallOptions): Promise<VerifyScrapingWarningResult> {
    return this.#auth.verifyScrapingWarning(options);
  }
  public detectCheckpointFromUrl(url: string, extraRules?: readonly CheckpointPatternRule[]): CheckpointDetectionResult {
    return this.#auth.detectCheckpointFromUrl(url, extraRules);
  }
  public inspectPageCheckpoint(page: PageDriver, extraRules?: readonly CheckpointPatternRule[]): Promise<CheckpointDetectionResult> {
    return this.#auth.inspectPageCheckpoint(page, extraRules);
  }
  public resolvePageUrl(page: PageDriver): Promise<string> {
    return this.#auth.resolvePageUrl(page);
  }
  public readErrorContext(error: unknown): string | undefined {
    return this.#auth.readDetailErrorContext(error);
  }
  public generate2faCode(secret: string, options?: TotpOptions): TotpGenerationResult {
    return this.#auth.generateTwoFactorCode(secret, options);
  }
  public get2faCode(secret: string, options?: TotpOptions): string {
    return this.#auth.getTwoFactorCode(secret, options);
  }
  public normalize2faSecret(secret: string): string {
    return this.#auth.normalizeTwoFactorSecret(secret);
  }
  public parseCookieString(options: ParseCookieStringOptions, profile?: WireProfile): PageCookie[] {
    return this.#auth.parseCookieString(options, profile);
  }
  public formatCookieHeader(cookies: readonly PageCookie[], domainFilter?: string): string {
    return this.#auth.formatCookieHeader(cookies, domainFilter);
  }
  public getPageCookieString(options: GetCookieStringOptions): Promise<string> {
    return this.#auth.getPageCookieString(options);
  }
  public applyCookiesToPage(page: PageDriver, cookies: string | readonly PageCookie[], options?: ApplyCookiesOptions): Promise<readonly PageCookie[]> {
    return this.#auth.applyCookiesToPage(page, cookies, options);
  }
  public resolveDefaultCookieDomain(profile?: WireProfile): string {
    return this.#auth.resolveDefaultCookieDomain(profile);
  }
}

/** Familiar profile, security, privacy, and contact management API wrapper over `AccountDomain`. */
export class AccountApi {
  readonly #account: AccountDomain;
  public constructor(account: AccountDomain) { this.#account = account; }

  public getCurrentUserId(options?: DomainCallOptions): string {
    return this.#account.resolveActorId(options);
  }
  public scanProfileHeader(uid: string, options?: DomainCallOptions): Promise<ProfileHeaderInfo> {
    return this.#account.getProfileHeader(uid, options);
  }
  public getInfoHoverCard(uid: string, options?: DomainCallOptions): Promise<ProfileHovercardInfo> {
    return this.#account.getProfileHovercard(uid, options);
  }
  public scanInfoSection(uid: string, routeType: ProfileRouteType, options?: BulkRouteTokenOptions): Promise<unknown> {
    return this.#account.getProfileAboutSection(uid, routeType, options);
  }
  public scanProfileInfoSections(uid: string, routeTypes: readonly ProfileRouteType[], options?: BulkRouteTokenOptions): Promise<ProfileInfoSectionsResult> {
    return this.#account.getProfileInfoSections(uid, routeTypes, options);
  }
  public scanProfileOverview(uid: string, options?: BulkRouteTokenOptions & { readonly includeOverview?: boolean; readonly includeBasicInfo?: boolean }): Promise<ProfileOverviewResult> {
    return this.#account.getProfileOverview(uid, options);
  }
  public scanBirthday(uid: string, options?: BulkRouteTokenOptions): Promise<string> {
    return this.#account.getProfileBirthday(uid, options);
  }
  public getFriendCount(uid: string, options?: DomainCallOptions): Promise<{ readonly text: string | undefined; readonly count: number }> {
    return this.#account.getProfileFriendCount(uid, options);
  }
  public scanCreateDate(pageId: string, options?: DomainCallOptions): Promise<number | null> {
    return this.#account.getProfileCreationDate(pageId, options);
  }
  public scanProfileByKeyword(keyword: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return this.#account.searchProfiles(keyword, options);
  }
  public scanProfileFollowers(uid: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return this.#account.listProfileFollowers(uid, options);
  }
  public scanProfileFollowing(uid: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return this.#account.listProfileFollowing(uid, options);
  }
  public scanProfileFriends(uid: string, search?: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return this.#account.listProfileFriends(uid, search, options);
  }
  public scanProfileImages(uid: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<ProfileImageEntry>> {
    return this.#account.listProfilePhotos(uid, options);
  }
  public scanOwnedPages(options?: ScanPaginationOptions): Promise<PaginateCursorResult<OwnedPageEntry>> {
    return this.#account.listOwnedPages(options);
  }
  public scanAccountFriends(uid?: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<BasicFriendEntry>> {
    return this.#account.listAccountFriends(uid, options);
  }
  public validateName(input: UpdateNameInput, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.validateProfileName(input, options);
  }
  public changeName(input: UpdateNameInput, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.updateProfileName(input, options);
  }
  public changeBio(bio: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.updateProfileBio(bio, options);
  }
  public changeAvatar(input: UpdateAvatarInput, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.updateProfileAvatar(input, options);
  }
  public changeCover(input: UpdateCoverInput, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.updateProfileCover(input, options);
  }
  public changeGender(gender: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.updateProfileGender(gender, options);
  }
  public changeWebsite(website: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.updateProfileWebsite(website, options);
  }
  public changeAddress(cityQueryOrId: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.updateProfileAddress(cityQueryOrId, options);
  }
  public lockProfile(enable: boolean, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.setProfileLock(enable, options);
  }
  public switchProfile(options: SwitchActorOptions): Promise<SwitchActorResult> {
    return this.#account.switchActor(options);
  }
  public reauthenticatePassword(password: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.reauthenticatePassword(password, options);
  }
  public getAuthChallengeOptions(encryptedContext: string, options?: DomainCallOptions): Promise<TwoStepChallengeInfo> {
    return this.#account.getTwoStepVerificationOptions(encryptedContext, options);
  }
  public verifyAuthChallenge(challenge: TwoStepChallengeInfo, options?: DomainCallOptions & { readonly twoFactorSecret?: string; readonly codeTimeoutMs?: number }): Promise<boolean> {
    return this.#account.verifyTwoStepChallenge(challenge, options);
  }
  public isSecurityChangeBlocked(options?: DomainCallOptions): Promise<boolean> {
    return this.#account.isSecurityChangeBlocked(options);
  }
  public changePassword(options: ChangePasswordOptions): Promise<MutationOutcome> {
    return this.#account.changePassword(options);
  }
  public getDeviceSessions(options?: DomainCallOptions): Promise<DeviceSession[]> {
    return this.#account.listDeviceSessions(options);
  }
  public logoutDevices(sessionIds?: readonly string[], options?: DomainCallOptions & { readonly logoutAll?: boolean }): Promise<MutationOutcome> {
    return this.#account.logoutDevices(sessionIds, options);
  }
  public logoutAllDevices(options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.logoutDevices(undefined, buildLogoutAllOptions(options));
  }
  public change2fa(options?: DomainCallOptions & { readonly force?: boolean; readonly codeTimeoutMs?: number }): Promise<TwoFactorRotationResult> {
    return this.#account.rotateTwoFactorSecret(options);
  }
  public changePrivacyToggle(nodeId: string, value: boolean, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.updatePrivacyToggle(nodeId, value, options);
  }
  public changePrivacy(options: ChangePrivacyOptions): Promise<MutationOutcome> {
    return this.#account.updatePrivacySetting(options);
  }
  public changePostPrivacy(storyId: string, state: PrivacyState, options?: DomainCallOptions): Promise<MutationOutcome> {
    return this.#account.updatePostPrivacy(storyId, state, options);
  }
  public getEmailsAndPhones(options?: DomainCallOptions): Promise<ContactPoint[]> {
    return this.#account.listContactPoints(options);
  }
  public removeContact(contactPoint: string, options?: DomainCallOptions & { readonly contactPointType?: 'EMAIL' | 'PHONE_NUMBER'; readonly password?: string }): Promise<MutationOutcome> {
    return this.#account.deleteContactPoint(contactPoint, options);
  }
  public removeUnusedEmails(options: RemoveUnusedContactsOptions): Promise<RemoveContactsSummary> {
    return this.#account.removeUnusedEmails(options);
  }
}

/** Familiar work, education, and locale settings API wrapper over `AccountDomain`. */
export class SettingApi {
  readonly #account: AccountDomain;
  public constructor(account: AccountDomain) { this.#account = account; }

  public searchProfileHubs(section: 'WORK_HISTORY' | 'HIGH_SCHOOL' | 'COLLEGE', query: string, options?: DomainCallOptions): Promise<HubEntry[]> {
    return this.#account.searchProfileHubs(section, query, options);
  }
  public changeJob(employerQuery: string, options?: UpdateWorkOptions): Promise<MutationOutcome> {
    return this.#account.updateWorkExperience(employerQuery, options);
  }
  public changeEducation(schoolQuery: string, options?: UpdateEducationOptions): Promise<MutationOutcome> {
    return this.#account.updateEducationExperience(schoolQuery, options);
  }
  public changeLanguage(locale: string, options?: DomainCallOptions): Promise<boolean> {
    return this.#account.updateLanguageLocale(locale, options);
  }
}
