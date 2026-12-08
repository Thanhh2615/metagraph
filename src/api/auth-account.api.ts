import type { WireProfile } from '../core/protocol/wire-profile.js';
import type { PageCookie } from '../core/session/cookie-jar.js';
import type { PageDriver } from '../core/transport/contracts.js';
import type { TotpOptions } from '../core/utils/totp.js';
import type { DomainCallOptions, DomainContext } from '../domains/_shared/context.js';
import type { PaginateCursorResult } from '../domains/_shared/pagination.js';
import * as accountFn from '../domains/account/index.js';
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
import * as authFn from '../domains/auth/index.js';
import type {
  ApplyCookiesOptions,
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

/** Authentication, cookie, checkpoint, and 2FA API bound directly to `DomainContext`. */
export class AuthApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public startLogin(options?: LoginFlowOptions): Promise<LoginResult> {
    return authFn.startLogin(this.#ctx, options);
  }
  public loginWithCookies(options?: LoginFlowOptions): Promise<LoginResult> {
    return authFn.loginWithCookies(this.#ctx, options);
  }
  public loginWithCredentials(options?: LoginFlowOptions): Promise<LoginResult> {
    return authFn.loginWithCredentials(this.#ctx, options);
  }
  public isLoggedIn(page: PageDriver, options?: SessionAuthCheckOptions): Promise<boolean> {
    const defaultProfile = this.#ctx.profile;
    const effective = defaultProfile !== undefined && options?.profile === undefined
      ? { ...options, profile: defaultProfile }
      : options;
    return authFn.isSessionAuthenticated(page, effective);
  }
  public checkLiveUid(uid: string, options?: CheckLiveUidsOptions): Promise<LiveCheckResult> {
    return authFn.checkLiveUid(this.#ctx, uid, options);
  }
  public checkLiveUids(uids: readonly string[], options?: CheckLiveUidsOptions): Promise<LiveCheckResult[]> {
    return authFn.checkLiveUids(this.#ctx, uids, options);
  }
  public verifyScrapingWarning(options?: DomainCallOptions): Promise<VerifyScrapingWarningResult> {
    return authFn.verifyScrapingWarning(this.#ctx, options);
  }
  public detectCheckpointFromUrl(url: string, extraRules?: readonly CheckpointPatternRule[]): CheckpointDetectionResult {
    return authFn.detectCheckpointFromUrl(url, extraRules);
  }
  public inspectPageCheckpoint(page: PageDriver, extraRules?: readonly CheckpointPatternRule[]): Promise<CheckpointDetectionResult> {
    return authFn.inspectPageCheckpoint(page, extraRules);
  }
  public resolvePageUrl(page: PageDriver): Promise<string> {
    return authFn.resolvePageUrl(page);
  }
  public readErrorContext(error: unknown): string | undefined {
    return authFn.readDetailErrorContext(error);
  }
  public generate2faCode(secret: string, options?: TotpOptions): TotpGenerationResult {
    return authFn.generateTwoFactorCode(secret, options);
  }
  public get2faCode(secret: string, options?: TotpOptions): string {
    return authFn.getTwoFactorCode(secret, options);
  }
  public normalize2faSecret(secret: string): string {
    return authFn.normalizeTwoFactorSecret(secret);
  }
  public parseCookieString(options: ParseCookieStringOptions, profile?: WireProfile): PageCookie[] {
    return authFn.parseCookieString(options, profile ?? this.#ctx.profile);
  }
  public formatCookieHeader(cookies: readonly PageCookie[], domainFilter?: string): string {
    return authFn.formatCookieHeader(cookies, domainFilter);
  }
  public getPageCookieString(options: GetCookieStringOptions): Promise<string> {
    return authFn.getPageCookieString(options);
  }
  public applyCookiesToPage(page: PageDriver, cookies: string | readonly PageCookie[], options?: ApplyCookiesOptions): Promise<readonly PageCookie[]> {
    const defaultProfile = this.#ctx.profile;
    const effective = defaultProfile !== undefined && options?.profile === undefined
      ? { ...options, profile: defaultProfile }
      : options;
    return authFn.applyCookiesToPage(page, cookies, effective);
  }
  public resolveDefaultCookieDomain(profile?: WireProfile): string {
    return authFn.resolveDefaultCookieDomain(profile ?? this.#ctx.profile);
  }
}

/** Profile, security, privacy, and contact management API bound directly to `DomainContext`. */
export class AccountApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public getCurrentUserId(options?: DomainCallOptions): string {
    return accountFn.resolveActorId(this.#ctx, options);
  }
  public scanProfileHeader(uid: string, options?: DomainCallOptions): Promise<ProfileHeaderInfo> {
    return accountFn.getProfileHeader(this.#ctx, uid, options);
  }
  public getInfoHoverCard(uid: string, options?: DomainCallOptions): Promise<ProfileHovercardInfo> {
    return accountFn.getProfileHovercard(this.#ctx, uid, options);
  }
  public scanInfoSection(uid: string, routeType: ProfileRouteType, options?: BulkRouteTokenOptions): Promise<unknown> {
    return accountFn.getProfileAboutSection(this.#ctx, uid, routeType, options);
  }
  public scanProfileInfoSections(uid: string, routeTypes: readonly ProfileRouteType[], options?: BulkRouteTokenOptions): Promise<ProfileInfoSectionsResult> {
    return accountFn.getProfileInfoSections(this.#ctx, uid, routeTypes, options);
  }
  public scanProfileOverview(uid: string, options?: BulkRouteTokenOptions & { readonly includeOverview?: boolean; readonly includeBasicInfo?: boolean }): Promise<ProfileOverviewResult> {
    return accountFn.getProfileOverview(this.#ctx, uid, options);
  }
  public scanBirthday(uid: string, options?: BulkRouteTokenOptions): Promise<string> {
    return accountFn.getProfileBirthday(this.#ctx, uid, options);
  }
  public getFriendCount(uid: string, options?: DomainCallOptions): Promise<{ readonly text: string | undefined; readonly count: number }> {
    return accountFn.getProfileFriendCount(this.#ctx, uid, options);
  }
  public scanCreateDate(pageId: string, options?: DomainCallOptions): Promise<number | null> {
    return accountFn.getProfileCreationDate(this.#ctx, pageId, options);
  }
  public scanProfileByKeyword(keyword: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return accountFn.searchProfiles(this.#ctx, keyword, options);
  }
  public scanProfileFollowers(uid: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return accountFn.listProfileFollowers(this.#ctx, uid, options);
  }
  public scanProfileFollowing(uid: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return accountFn.listProfileFollowing(this.#ctx, uid, options);
  }
  public scanProfileFriends(uid: string, search?: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return accountFn.listProfileFriends(this.#ctx, uid, search, options);
  }
  public scanProfileImages(uid: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<ProfileImageEntry>> {
    return accountFn.listProfilePhotos(this.#ctx, uid, options);
  }
  public scanOwnedPages(options?: ScanPaginationOptions): Promise<PaginateCursorResult<OwnedPageEntry>> {
    return accountFn.listOwnedPages(this.#ctx, options);
  }
  public scanAccountFriends(uid?: string, options?: ScanPaginationOptions): Promise<PaginateCursorResult<BasicFriendEntry>> {
    return accountFn.listAccountFriends(this.#ctx, uid, options);
  }
  public validateName(input: UpdateNameInput, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.validateProfileName(this.#ctx, input, options);
  }
  public changeName(input: UpdateNameInput, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.updateProfileName(this.#ctx, input, options);
  }
  public changeBio(bio: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.updateProfileBio(this.#ctx, bio, options);
  }
  public changeAvatar(input: UpdateAvatarInput, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.updateProfileAvatar(this.#ctx, input, options);
  }
  public changeCover(input: UpdateCoverInput, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.updateProfileCover(this.#ctx, input, options);
  }
  public changeGender(gender: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.updateProfileGender(this.#ctx, gender, options);
  }
  public changeWebsite(website: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.updateProfileWebsite(this.#ctx, website, options);
  }
  public changeAddress(cityQueryOrId: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.updateProfileAddress(this.#ctx, cityQueryOrId, options);
  }
  public lockProfile(enable: boolean, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.setProfileLock(this.#ctx, enable, options);
  }
  public switchProfile(options: SwitchActorOptions): Promise<SwitchActorResult> {
    return accountFn.switchActor(this.#ctx, options);
  }
  public reauthenticatePassword(password: string, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.reauthenticatePassword(this.#ctx, password, options);
  }
  public getAuthChallengeOptions(encryptedContext: string, options?: DomainCallOptions): Promise<TwoStepChallengeInfo> {
    return accountFn.getTwoStepVerificationOptions(this.#ctx, encryptedContext, options);
  }
  public verifyAuthChallenge(challenge: TwoStepChallengeInfo, options?: DomainCallOptions & { readonly twoFactorSecret?: string; readonly codeTimeoutMs?: number }): Promise<boolean> {
    return accountFn.verifyTwoStepChallenge(this.#ctx, challenge, options);
  }
  public isSecurityChangeBlocked(options?: DomainCallOptions): Promise<boolean> {
    return accountFn.isSecurityChangeBlocked(this.#ctx, options);
  }
  public changePassword(options: ChangePasswordOptions): Promise<MutationOutcome> {
    return accountFn.changePassword(this.#ctx, options);
  }
  public getDeviceSessions(options?: DomainCallOptions): Promise<DeviceSession[]> {
    return accountFn.listDeviceSessions(this.#ctx, options);
  }
  public logoutDevices(sessionIds?: readonly string[], options?: DomainCallOptions & { readonly logoutAll?: boolean }): Promise<MutationOutcome> {
    return accountFn.logoutDevices(this.#ctx, sessionIds, options);
  }
  public logoutAllDevices(options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.logoutDevices(this.#ctx, undefined, buildLogoutAllOptions(options));
  }
  public change2fa(options?: DomainCallOptions & { readonly force?: boolean; readonly codeTimeoutMs?: number }): Promise<TwoFactorRotationResult> {
    return accountFn.rotateTwoFactorSecret(this.#ctx, options);
  }
  public changePrivacyToggle(nodeId: string, value: boolean, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.updatePrivacyToggle(this.#ctx, nodeId, value, options);
  }
  public changePrivacy(options: ChangePrivacyOptions): Promise<MutationOutcome> {
    return accountFn.updatePrivacySetting(this.#ctx, options);
  }
  public changePostPrivacy(storyId: string, state: PrivacyState, options?: DomainCallOptions): Promise<MutationOutcome> {
    return accountFn.updatePostPrivacy(this.#ctx, storyId, state, options);
  }
  public getEmailsAndPhones(options?: DomainCallOptions): Promise<ContactPoint[]> {
    return accountFn.listContactPoints(this.#ctx, options);
  }
  public removeContact(contactPoint: string, options?: DomainCallOptions & { readonly contactPointType?: 'EMAIL' | 'PHONE_NUMBER'; readonly password?: string }): Promise<MutationOutcome> {
    return accountFn.deleteContactPoint(this.#ctx, contactPoint, options);
  }
  public removeUnusedEmails(options: RemoveUnusedContactsOptions): Promise<RemoveContactsSummary> {
    return accountFn.removeUnusedEmails(this.#ctx, options);
  }
}

/** Work, education, and locale settings API bound directly to `DomainContext`. */
export class SettingApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public searchProfileHubs(section: 'WORK_HISTORY' | 'HIGH_SCHOOL' | 'COLLEGE', query: string, options?: DomainCallOptions): Promise<HubEntry[]> {
    return accountFn.searchProfileHubs(this.#ctx, section, query, options);
  }
  public changeJob(employerQuery: string, options?: UpdateWorkOptions): Promise<MutationOutcome> {
    return accountFn.updateWorkExperience(this.#ctx, employerQuery, options);
  }
  public changeEducation(schoolQuery: string, options?: UpdateEducationOptions): Promise<MutationOutcome> {
    return accountFn.updateEducationExperience(this.#ctx, schoolQuery, options);
  }
  /** Updates account UI locale via `account.updateLanguageLocale` and returns a boolean success flag (see also `PostApi.setLocale`). */
  public changeLanguage(locale: string, options?: DomainCallOptions): Promise<boolean> {
    return accountFn.updateLanguageLocale(this.#ctx, locale, options);
  }
}
