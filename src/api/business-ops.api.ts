import type { DomainCallOptions } from '../domains/_shared/context.js';
import { formatCommentMessage, type FormattedCommentMessage, type MentionNameResolver, spinText, type SpinTextOptions } from '../domains/_shared/text.js';
import type {
  AccountDomain,
  BulkRouteTokenOptions,
  ProfileCollectionKind,
  ProfileRouteType,
  ResolvedEntityResult,
  RouteTokenEntry,
  SwitchActorOptions,
  SwitchActorResult,
} from '../domains/account/index.js';
import type {
  AcceptBusinessInvitationInput,
  AccountQualitySummary,
  AddBackupUserInput,
  AddPagesToAssetGroupInput,
  AssignPageToAgencyInput,
  AssignUserToAssetInput,
  BusinessAccountSummary,
  BusinessAssetCallOptions,
  BusinessAssetPage,
  BusinessDomain,
  BusinessGraphClient,
  BusinessMutationResult,
  BusinessOverviewResult,
  BusinessTokenEntry,
  BusinessTokenRequest,
  BusinessTokenScope,
  BusinessTokenStore,
  ClaimPageInput,
  CreateAssetGroupInput,
  CreateBusinessInput,
  RemovePageFromBusinessInput,
  UserPagePermissionEntry,
} from '../domains/business/index.js';
import type { LivestreamDomain } from '../domains/index.js';
import type { InteractionsDomain } from '../domains/interactions/index.js';
import type {
  AttachFeaturedLinkInput,
  AttachFeaturedLinkResult,
  BroadcastCreated,
  BroadcastSessionInput,
  BroadcastSessionResult,
  BroadcastStatusResult,
  CreateBroadcastInput,
  EditBroadcastMetadataInput,
  EditBroadcastTitleInput,
  EndBroadcastInput,
  ReadyBroadcastInput,
  RtmpStreamHandle,
  SendViewHeartbeatInput,
  StartRtmpStreamInput,
  ViewHeartbeatResult,
} from '../domains/livestream/index.js';
import type { DownloadedMedia, DownloadMediaOptions, MediaDomain } from '../domains/media/index.js';
import type {
  IdentityFlowResult,
  RecoveryDetectionResult,
  RecoveryDomain,
  RecoveryRule,
  RunIdentityFlowInput,
  RunVerificationFlowInput,
  VerificationFlowResult,
} from '../domains/recovery/index.js';

/** Familiar business portfolio, token, and quality inspection API wrapper over `BusinessDomain`. */
export class BusinessApi {
  readonly #business: BusinessDomain;
  public constructor(business: BusinessDomain) { this.#business = business; }

  public get tokenStore(): BusinessTokenStore {
    return this.#business.tokenStore;
  }
  public get graph(): BusinessGraphClient {
    return this.#business.graph;
  }
  public getToken(request?: BusinessTokenRequest): Promise<BusinessTokenEntry> {
    return this.#business.getToken(request);
  }
  public invalidateToken(scope?: BusinessTokenScope, businessId?: string): void {
    this.#business.invalidateToken(scope, businessId);
  }
  public summarizeQuality(payload: unknown, nowMs?: number, businessId?: string): AccountQualitySummary {
    return this.#business.summarizeQuality(payload, nowMs, businessId);
  }
  public getBusinesses(opts?: BusinessAssetCallOptions): Promise<BusinessAccountSummary[]> {
    return this.#business.listBusinesses(opts);
  }
  public getBusinessDetail(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAccountSummary> {
    return this.#business.getDetail(businessId, opts);
  }
  public getBusinessInfo(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAccountSummary> {
    return this.#business.getInfo(businessId, opts);
  }
  public getAccountQuality(businessId: string, nowMs?: number, opts?: BusinessAssetCallOptions): Promise<AccountQualitySummary> {
    return this.#business.getAccountQuality(businessId, nowMs, opts);
  }
  public loadBusinessOverview(businessId: string, nowMs?: number, opts?: BusinessAssetCallOptions): Promise<BusinessOverviewResult> {
    return this.#business.loadOverview(businessId, nowMs, opts);
  }
  public getUserPagePermissions(opts?: BusinessAssetCallOptions): Promise<UserPagePermissionEntry[]> {
    return this.#business.listUserPagePermissions(opts);
  }
  public getOwnedPages(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAssetPage[]> {
    return this.#business.listOwnedPages(businessId, opts);
  }
  public getDisabledPages(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAssetPage[]> {
    return this.#business.listDisabledPages(businessId, opts);
  }
  public addPageToBusiness(input: ClaimPageInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.claimPage(input, opts);
  }
  public addPagesToBusiness(businessId: string, pageIds: readonly string[], options?: Omit<ClaimPageInput, 'businessId' | 'pageId'>, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult[]> {
    return this.#business.claimPages(businessId, pageIds, options, opts);
  }
  public removePageFromBusiness(input: RemovePageFromBusinessInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.removePage(input, opts);
  }
  public removePagesFromBusiness(businessId: string, pageIds: readonly string[], opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult[]> {
    return this.#business.removePages(businessId, pageIds, opts);
  }
  public addPageToAgency(input: AssignPageToAgencyInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.assignPageToAgency(input, opts);
  }
  public createAssetGroup(input: CreateAssetGroupInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.createAssetGroup(input, opts);
  }
  public addPagesToAssetGroup(input: AddPagesToAssetGroupInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.addPagesToAssetGroup(input, opts);
  }
  public createAssetGroupWithPages(input: CreateAssetGroupInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.createAssetGroupWithPages(input, opts);
  }
  public addPageAdmin(input: AssignUserToAssetInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.assignUserToAsset(input, opts);
  }
  public activatePage(profileId: string, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.reactivateProfile(profileId, opts);
  }
  public renameBusiness(businessId: string, newName: string, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.renameBusiness(businessId, newName, opts);
  }
  public addBackupAdmin(input: AddBackupUserInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.addBackupUser(input, opts);
  }
  public createBusiness(input: CreateBusinessInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.createBusinessAccount(input, opts);
  }
  public acceptBusinessInvitation(input: AcceptBusinessInvitationInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return this.#business.acceptInvitation(input, opts);
  }
}

/** Familiar checkpoint recovery and identity verification API wrapper over `RecoveryDomain`. */
export class RecoveryApi {
  readonly #recovery: RecoveryDomain;
  public constructor(recovery: RecoveryDomain) { this.#recovery = recovery; }

  public detectFlow(url: string, html?: string, customRules?: readonly RecoveryRule[]): RecoveryDetectionResult {
    return this.#recovery.detectFlow(url, html, customRules);
  }
  public extractStepToken(htmlOrPayload: string): string | undefined {
    return this.#recovery.extractStepToken(htmlOrPayload);
  }
  public startAccountUnlock(input: RunIdentityFlowInput, options?: DomainCallOptions): Promise<IdentityFlowResult> {
    return this.#recovery.runIdentityFlow(input, options);
  }
  public startIdentityVerification(input: RunVerificationFlowInput, options?: DomainCallOptions): Promise<VerificationFlowResult> {
    return this.#recovery.runVerificationFlow(input, options);
  }
}

/** Familiar broadcast lifecycle and RTMP streaming API wrapper over `LivestreamDomain`. */
export class LivestreamApi {
  readonly #livestream: LivestreamDomain;
  public constructor(livestream: LivestreamDomain) { this.#livestream = livestream; }

  public createLivestream(input?: CreateBroadcastInput, opts?: DomainCallOptions): Promise<BroadcastCreated> {
    return this.#livestream.create(input, opts);
  }
  public readyLivestream(input: ReadyBroadcastInput, opts?: DomainCallOptions): Promise<BroadcastStatusResult> {
    return this.#livestream.ready(input, opts);
  }
  public checkLiveStatus(videoId: string, opts?: DomainCallOptions): Promise<BroadcastStatusResult> {
    return this.#livestream.status(videoId, opts);
  }
  public editTitle(input: EditBroadcastTitleInput, opts?: DomainCallOptions): Promise<unknown> {
    return this.#livestream.editTitle(input, opts);
  }
  public editMetadata(input: EditBroadcastMetadataInput, opts?: DomainCallOptions): Promise<unknown> {
    return this.#livestream.editMetadata(input, opts);
  }
  public attachFeaturedLink(input: AttachFeaturedLinkInput, opts?: DomainCallOptions): Promise<AttachFeaturedLinkResult> {
    return this.#livestream.attachFeaturedLink(input, opts);
  }
  public endLivestream(input: EndBroadcastInput, opts?: DomainCallOptions): Promise<BroadcastStatusResult> {
    return this.#livestream.end(input, opts);
  }
  public increaseLiveViews(input: SendViewHeartbeatInput, opts?: DomainCallOptions): Promise<ViewHeartbeatResult> {
    return this.#livestream.sendViewHeartbeat(input, opts);
  }
  public startRtmpStream(input: StartRtmpStreamInput): Promise<RtmpStreamHandle> {
    return this.#livestream.startRtmpStream(input);
  }
  public stopRtmpStream(handle: RtmpStreamHandle, graceMs?: number): Promise<void> {
    return this.#livestream.stopStream(handle, graceMs);
  }
  public startLivestream(input: BroadcastSessionInput, opts?: DomainCallOptions): Promise<BroadcastSessionResult> {
    return this.#livestream.startBroadcastSession(input, opts);
  }
}

/** Familiar cross-domain utility wrapper exposing routing, URL resolution, download, and text helpers. */
export class UtilsApi {
  readonly #account: AccountDomain;
  readonly #media: MediaDomain;
  readonly #interactions: InteractionsDomain;
  public constructor(account: AccountDomain, media: MediaDomain, interactions: InteractionsDomain) {
    this.#account = account;
    this.#media = media;
    this.#interactions = interactions;
  }

  public getCurrentUserId(options?: DomainCallOptions): string {
    return this.#account.resolveActorId(options);
  }
  public changeLanguage(locale: string, options?: DomainCallOptions): Promise<boolean> {
    return this.#account.updateLanguageLocale(locale, options);
  }
  public switchProfile(options: SwitchActorOptions): Promise<SwitchActorResult> {
    return this.#account.switchActor(options);
  }
  public getRouteTokens(links: readonly string[], options?: BulkRouteTokenOptions): Promise<Record<string, RouteTokenEntry>> {
    return this.#account.getBulkRouteTokens(links, options);
  }
  public getRouteLink(uid: string, routeType: ProfileRouteType): string {
    return this.#account.getRouteLink(uid, routeType);
  }
  public encodeAppCollectionToken(uid: string, sectionId: string, collectionId: string): string {
    return this.#account.encodeAppCollectionToken(uid, sectionId, collectionId);
  }
  public encodeAppSectionToken(uid: string, sectionId: string): string {
    return this.#account.encodeAppSectionToken(uid, sectionId);
  }
  public getCollectionToken(uid: string, kind: ProfileCollectionKind, options?: BulkRouteTokenOptions): Promise<string | undefined> {
    return this.#account.getCollectionToken(uid, kind, options);
  }
  public getPostIdFromUrl(url: string, options?: DomainCallOptions): Promise<string | null> {
    return this.#account.getPostIdFromUrl(url, options);
  }
  public resolveEntityIdFromUrl(link: string, options?: DomainCallOptions): Promise<ResolvedEntityResult> {
    return this.#account.resolveEntityIdFromUrl(link, options);
  }
  public resolveRedirectUrl(url: string, options?: { readonly maxHops?: number; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<string> {
    return this.#account.resolveRedirectUrl(url, options);
  }
  public downloadFromUrl(url: string, options: DownloadMediaOptions): Promise<DownloadedMedia> {
    return this.#media.downloadMediaFromUrl(url, options);
  }
  public scrapeShareLink(linkUrl: string, options?: DomainCallOptions): Promise<string | undefined> {
    return this.#interactions.scrapeShareLink(linkUrl, options);
  }
  public spinText(template: string, options?: SpinTextOptions): string {
    return spinText(template, options);
  }
  public formatCommentMessage(commentText: string, resolveName?: MentionNameResolver): Promise<FormattedCommentMessage> {
    return formatCommentMessage(commentText, resolveName);
  }
}
