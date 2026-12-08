import type { DomainCallOptions, DomainContext } from '../domains/_shared/context.js';
import {
  formatCommentMessage,
  type FormattedCommentMessage,
  type MentionNameResolver,
  spinText,
  type SpinTextOptions,
} from '../domains/_shared/text.js';
import * as accountFn from '../domains/account/index.js';
import type {
  BulkRouteTokenOptions,
  ProfileCollectionKind,
  ProfileRouteType,
  ResolvedEntityResult,
  RouteTokenEntry,
  SwitchActorOptions,
  SwitchActorResult,
} from '../domains/account/index.js';
import * as businessFn from '../domains/business/index.js';
import {
  BusinessGraphClient,
  BusinessTokenStore,
  type AcceptBusinessInvitationInput,
  type AccountQualitySummary,
  type AddBackupUserInput,
  type AddPagesToAssetGroupInput,
  type AssignPageToAgencyInput,
  type AssignUserToAssetInput,
  type BusinessAccountSummary,
  type BusinessAssetCallOptions,
  type BusinessAssetPage,
  type BusinessMutationResult,
  type BusinessOverviewResult,
  type BusinessTokenEntry,
  type BusinessTokenRequest,
  type BusinessTokenScope,
  type BusinessTokenStoreOptions,
  type ClaimPageInput,
  type CreateAssetGroupInput,
  type CreateBusinessInput,
  type RemovePageFromBusinessInput,
  type UserPagePermissionEntry,
} from '../domains/business/index.js';
import * as interactionsFn from '../domains/interactions/index.js';
import * as livestreamFn from '../domains/livestream/index.js';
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
import * as mediaFn from '../domains/media/index.js';
import type { DownloadedMedia, DownloadMediaOptions } from '../domains/media/index.js';
import * as recoveryFn from '../domains/recovery/index.js';
import type {
  IdentityFlowResult,
  RecoveryDetectionResult,
  RecoveryRule,
  RunIdentityFlowInput,
  RunVerificationFlowInput,
  VerificationFlowResult,
} from '../domains/recovery/index.js';

/** Business portfolio, token, and quality inspection API sharing one `BusinessTokenStore` and `BusinessGraphClient`. */
export class BusinessApi {
  readonly #ctx: DomainContext;
  readonly #tokenStore: BusinessTokenStore;
  readonly #graph: BusinessGraphClient;

  public constructor(ctx: DomainContext, tokenStoreOptions?: BusinessTokenStoreOptions) {
    this.#ctx = ctx;
    this.#tokenStore = new BusinessTokenStore(ctx, tokenStoreOptions);
    this.#graph = new BusinessGraphClient(ctx, this.#tokenStore);
  }

  #withSharedDeps(opts?: BusinessAssetCallOptions): BusinessAssetCallOptions {
    return {
      ...opts,
      tokenStore: opts?.tokenStore ?? this.#tokenStore,
      graph: opts?.graph ?? this.#graph,
    };
  }

  public get tokenStore(): BusinessTokenStore {
    return this.#tokenStore;
  }
  public get graph(): BusinessGraphClient {
    return this.#graph;
  }
  public getToken(request?: BusinessTokenRequest): Promise<BusinessTokenEntry> {
    return this.#tokenStore.getToken(request);
  }
  public invalidateToken(scope?: BusinessTokenScope, businessId?: string): void {
    this.#tokenStore.invalidate(scope, businessId);
  }
  public summarizeQuality(payload: unknown, nowMs?: number, businessId?: string): AccountQualitySummary {
    return businessFn.summarizeAccountQuality(payload, nowMs, businessId);
  }
  public getBusinesses(opts?: BusinessAssetCallOptions): Promise<BusinessAccountSummary[]> {
    return businessFn.listBusinesses(this.#ctx, this.#withSharedDeps(opts));
  }
  public getBusinessDetail(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAccountSummary> {
    return businessFn.getBusinessDetail(this.#ctx, businessId, this.#withSharedDeps(opts));
  }
  public getBusinessInfo(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAccountSummary> {
    return businessFn.getBusinessInfo(this.#ctx, businessId, this.#withSharedDeps(opts));
  }
  public getAccountQuality(businessId: string, nowMs?: number, opts?: BusinessAssetCallOptions): Promise<AccountQualitySummary> {
    return businessFn.getAccountQuality(this.#ctx, businessId, nowMs, this.#withSharedDeps(opts));
  }
  public loadBusinessOverview(businessId: string, nowMs?: number, opts?: BusinessAssetCallOptions): Promise<BusinessOverviewResult> {
    return businessFn.loadOverview(this.#ctx, businessId, nowMs, this.#withSharedDeps(opts));
  }
  public getUserPagePermissions(opts?: BusinessAssetCallOptions): Promise<UserPagePermissionEntry[]> {
    return businessFn.listUserPagePermissions(this.#ctx, this.#withSharedDeps(opts));
  }
  public getOwnedPages(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAssetPage[]> {
    return businessFn.listOwnedPages(this.#ctx, businessId, this.#withSharedDeps(opts));
  }
  public getDisabledPages(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAssetPage[]> {
    return businessFn.listDisabledPages(this.#ctx, businessId, this.#withSharedDeps(opts));
  }
  public addPageToBusiness(input: ClaimPageInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.claimPage(this.#ctx, input, this.#withSharedDeps(opts));
  }
  public addPagesToBusiness(
    businessId: string,
    pageIds: readonly string[],
    options?: Omit<ClaimPageInput, 'businessId' | 'pageId'>,
    opts?: BusinessAssetCallOptions,
  ): Promise<BusinessMutationResult[]> {
    return businessFn.claimPages(this.#ctx, businessId, pageIds, options, this.#withSharedDeps(opts));
  }
  public removePageFromBusiness(input: RemovePageFromBusinessInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.removePage(this.#ctx, input, this.#withSharedDeps(opts));
  }
  public removePagesFromBusiness(businessId: string, pageIds: readonly string[], opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult[]> {
    return businessFn.removePages(this.#ctx, businessId, pageIds, this.#withSharedDeps(opts));
  }
  public addPageToAgency(input: AssignPageToAgencyInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.assignPageToAgency(this.#ctx, input, this.#withSharedDeps(opts));
  }
  public createAssetGroup(input: CreateAssetGroupInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.createAssetGroup(this.#ctx, input, this.#withSharedDeps(opts));
  }
  public addPagesToAssetGroup(input: AddPagesToAssetGroupInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.addPagesToAssetGroup(this.#ctx, input, this.#withSharedDeps(opts));
  }
  public createAssetGroupWithPages(input: CreateAssetGroupInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.createAssetGroupWithPages(this.#ctx, input, this.#withSharedDeps(opts));
  }
  public addPageAdmin(input: AssignUserToAssetInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.assignUserToAsset(this.#ctx, input, this.#withSharedDeps(opts));
  }
  public activatePage(profileId: string, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.reactivateProfile(this.#ctx, profileId, this.#withSharedDeps(opts));
  }
  public renameBusiness(businessId: string, newName: string, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.renameBusiness(this.#ctx, businessId, newName, this.#withSharedDeps(opts));
  }
  public addBackupAdmin(input: AddBackupUserInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.addBackupUser(this.#ctx, input, this.#withSharedDeps(opts));
  }
  public createBusiness(input: CreateBusinessInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.createBusinessAccount(this.#ctx, input, this.#withSharedDeps(opts));
  }
  public acceptBusinessInvitation(input: AcceptBusinessInvitationInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult> {
    return businessFn.acceptInvitation(this.#ctx, input, this.#withSharedDeps(opts));
  }
}

/** Checkpoint recovery and identity verification API bound directly to `DomainContext`. */
export class RecoveryApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public detectFlow(url: string, html?: string, customRules?: readonly RecoveryRule[]): RecoveryDetectionResult {
    return recoveryFn.detectRecoveryFlow(url, html, customRules);
  }
  public extractStepToken(htmlOrPayload: string): string | undefined {
    return recoveryFn.extractStepToken(htmlOrPayload);
  }
  public startAccountUnlock(input: RunIdentityFlowInput, options?: DomainCallOptions): Promise<IdentityFlowResult> {
    return recoveryFn.runIdentityRecoveryFlow(this.#ctx, input, options);
  }
  public startIdentityVerification(input: RunVerificationFlowInput, options?: DomainCallOptions): Promise<VerificationFlowResult> {
    return recoveryFn.runVerificationFlow(this.#ctx, input, options);
  }
}

/** Broadcast lifecycle and RTMP streaming API bound directly to `DomainContext`. */
export class LivestreamApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public createLivestream(input?: CreateBroadcastInput, opts?: DomainCallOptions): Promise<BroadcastCreated> {
    return livestreamFn.createBroadcast(this.#ctx, input, opts);
  }
  public readyLivestream(input: ReadyBroadcastInput, opts?: DomainCallOptions): Promise<BroadcastStatusResult> {
    return livestreamFn.readyBroadcast(this.#ctx, input, opts);
  }
  public checkLiveStatus(videoId: string, opts?: DomainCallOptions): Promise<BroadcastStatusResult> {
    return livestreamFn.getBroadcastStatus(this.#ctx, videoId, opts);
  }
  public editTitle(input: EditBroadcastTitleInput, opts?: DomainCallOptions): Promise<unknown> {
    return livestreamFn.editBroadcastTitle(this.#ctx, input, opts);
  }
  public editMetadata(input: EditBroadcastMetadataInput, opts?: DomainCallOptions): Promise<unknown> {
    return livestreamFn.editBroadcastMetadata(this.#ctx, input, opts);
  }
  public attachFeaturedLink(input: AttachFeaturedLinkInput, opts?: DomainCallOptions): Promise<AttachFeaturedLinkResult> {
    return livestreamFn.attachFeaturedLink(this.#ctx, input, opts);
  }
  public endLivestream(input: EndBroadcastInput, opts?: DomainCallOptions): Promise<BroadcastStatusResult> {
    return livestreamFn.endBroadcast(this.#ctx, input, opts);
  }
  public increaseLiveViews(input: SendViewHeartbeatInput, opts?: DomainCallOptions): Promise<ViewHeartbeatResult> {
    return livestreamFn.sendViewHeartbeat(this.#ctx, input, opts);
  }
  public startRtmpStream(input: StartRtmpStreamInput): Promise<RtmpStreamHandle> {
    return livestreamFn.startRtmpStream(input);
  }
  public stopRtmpStream(handle: RtmpStreamHandle, graceMs?: number): Promise<void> {
    return livestreamFn.stopStream(handle, graceMs);
  }
  public startLivestream(input: BroadcastSessionInput, opts?: DomainCallOptions): Promise<BroadcastSessionResult> {
    return livestreamFn.startBroadcastSession(this.#ctx, input, opts);
  }
}

/** Cross-domain utility API exposing routing, URL resolution, download, and text helpers. */
export class UtilsApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public getCurrentUserId(options?: DomainCallOptions): string {
    return accountFn.resolveActorId(this.#ctx, options);
  }
  /** Updates account UI locale via `account.updateLanguageLocale` and returns a boolean success flag (see also `PostApi.setLocale`). */
  public changeLanguage(locale: string, options?: DomainCallOptions): Promise<boolean> {
    return accountFn.updateLanguageLocale(this.#ctx, locale, options);
  }
  public switchProfile(options: SwitchActorOptions): Promise<SwitchActorResult> {
    return accountFn.switchActor(this.#ctx, options);
  }
  public getRouteTokens(links: readonly string[], options?: BulkRouteTokenOptions): Promise<Record<string, RouteTokenEntry>> {
    return accountFn.getBulkRouteTokens(this.#ctx, links, options);
  }
  public getRouteLink(uid: string, routeType: ProfileRouteType): string {
    return accountFn.getRouteLink(uid, routeType);
  }
  public encodeAppCollectionToken(uid: string, sectionId: string, collectionId: string): string {
    return accountFn.encodeAppCollectionToken(uid, sectionId, collectionId);
  }
  public encodeAppSectionToken(uid: string, sectionId: string): string {
    return accountFn.encodeAppSectionToken(uid, sectionId);
  }
  public getCollectionToken(uid: string, kind: ProfileCollectionKind, options?: BulkRouteTokenOptions): Promise<string | undefined> {
    return accountFn.getCollectionToken(this.#ctx, uid, kind, options);
  }
  public getPostIdFromUrl(url: string, options?: DomainCallOptions): Promise<string | null> {
    return accountFn.getPostIdFromUrl(this.#ctx, url, options);
  }
  public resolveEntityIdFromUrl(link: string, options?: DomainCallOptions): Promise<ResolvedEntityResult> {
    return accountFn.resolveEntityIdFromUrl(this.#ctx, link, options);
  }
  /** Follows HTTP 3xx redirects using `HEAD` with transient retries (no `GET` fallback; see `UploadApi.resolveRedirectUrl`). */
  public resolveRedirectUrl(url: string, options?: { readonly maxHops?: number; readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<string> {
    return accountFn.resolveRedirectUrl(this.#ctx, url, options);
  }
  public downloadFromUrl(url: string, options: DownloadMediaOptions): Promise<DownloadedMedia> {
    return mediaFn.downloadMediaFromUrl(this.#ctx, url, options);
  }
  public scrapeShareLink(linkUrl: string, options?: DomainCallOptions): Promise<string | undefined> {
    return interactionsFn.scrapeShareLink(this.#ctx, linkUrl, options);
  }
  public spinText(template: string, options?: SpinTextOptions): string {
    return spinText(template, options);
  }
  public formatCommentMessage(commentText: string, resolveName?: MentionNameResolver): Promise<FormattedCommentMessage> {
    return formatCommentMessage(commentText, resolveName);
  }
}
