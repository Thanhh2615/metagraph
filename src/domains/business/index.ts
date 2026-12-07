import type { DomainContext } from '../_shared/context.js';
import {
  acceptInvitation,
  addBackupUser,
  addPagesToAssetGroup,
  assignPageToAgency,
  assignUserToAsset,
  claimPage,
  claimPages,
  createAssetGroup,
  createAssetGroupWithPages,
  createBusinessAccount,
  getAccountQuality,
  getBusinessDetail,
  getBusinessInfo,
  listBusinesses,
  listDisabledPages,
  listOwnedPages,
  listUserPagePermissions,
  loadOverview,
  reactivateProfile,
  removePage,
  removePages,
  renameBusiness,
  type BusinessAssetCallOptions,
} from './assets.js';
import { BusinessGraphClient } from './graph-client.js';
import { summarizeAccountQuality } from './quality.js';
import { BusinessTokenStore } from './token-store.js';
import type {
  AcceptBusinessInvitationInput,
  AccountQualitySummary,
  AddBackupUserInput,
  AddPagesToAssetGroupInput,
  AssignPageToAgencyInput,
  AssignUserToAssetInput,
  BusinessAccountSummary,
  BusinessAssetPage,
  BusinessMutationResult,
  BusinessOverviewResult,
  BusinessTokenEntry,
  BusinessTokenRequest,
  BusinessTokenScope,
  BusinessTokenStoreOptions,
  ClaimPageInput,
  CreateAssetGroupInput,
  CreateBusinessInput,
  RemovePageFromBusinessInput,
  UserPagePermissionEntry,
} from './types.js';

export * from './assets.js';
export * from './graph-client.js';
export * from './quality.js';
export * from './token-store.js';
export * from './types.js';

/** Bound `business` domain facade returned by `createBusinessDomain`. */
export interface BusinessDomain {
  readonly tokenStore: BusinessTokenStore;
  readonly graph: BusinessGraphClient;
  getToken(request?: BusinessTokenRequest): Promise<BusinessTokenEntry>;
  invalidateToken(scope?: BusinessTokenScope, businessId?: string): void;
  summarizeQuality(payload: unknown, nowMs?: number, businessId?: string): AccountQualitySummary;
  listBusinesses(opts?: BusinessAssetCallOptions): Promise<BusinessAccountSummary[]>;
  getDetail(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAccountSummary>;
  getInfo(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAccountSummary>;
  getAccountQuality(businessId: string, nowMs?: number, opts?: BusinessAssetCallOptions): Promise<AccountQualitySummary>;
  loadOverview(businessId: string, nowMs?: number, opts?: BusinessAssetCallOptions): Promise<BusinessOverviewResult>;
  listUserPagePermissions(opts?: BusinessAssetCallOptions): Promise<UserPagePermissionEntry[]>;
  listOwnedPages(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAssetPage[]>;
  listDisabledPages(businessId: string, opts?: BusinessAssetCallOptions): Promise<BusinessAssetPage[]>;
  claimPage(input: ClaimPageInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  claimPages(businessId: string, pageIds: readonly string[], options?: Omit<ClaimPageInput, 'businessId' | 'pageId'>, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult[]>;
  removePage(input: RemovePageFromBusinessInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  removePages(businessId: string, pageIds: readonly string[], opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult[]>;
  assignPageToAgency(input: AssignPageToAgencyInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  createAssetGroup(input: CreateAssetGroupInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  addPagesToAssetGroup(input: AddPagesToAssetGroupInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  createAssetGroupWithPages(input: CreateAssetGroupInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  assignUserToAsset(input: AssignUserToAssetInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  reactivateProfile(profileId: string, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  renameBusiness(businessId: string, newName: string, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  addBackupUser(input: AddBackupUserInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  createBusinessAccount(input: CreateBusinessInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
  acceptInvitation(input: AcceptBusinessInvitationInput, opts?: BusinessAssetCallOptions): Promise<BusinessMutationResult>;
}

/** Creates a bound `BusinessDomain` client facade sharing a single token store and Graph client. */
export function createBusinessDomain(ctx: DomainContext, tokenStoreOptions?: BusinessTokenStoreOptions): BusinessDomain {
  const tokenStore = new BusinessTokenStore(ctx, tokenStoreOptions);
  const graph = new BusinessGraphClient(ctx, tokenStore);
  const withSharedDeps = (opts?: BusinessAssetCallOptions): BusinessAssetCallOptions => ({
    ...opts,
    tokenStore: opts?.tokenStore ?? tokenStore,
    graph: opts?.graph ?? graph,
  });

  return {
    tokenStore,
    graph,
    getToken: (request) => tokenStore.getToken(request),
    invalidateToken: (scope, businessId) => tokenStore.invalidate(scope, businessId),
    summarizeQuality: (payload, nowMs, businessId) => summarizeAccountQuality(payload, nowMs, businessId),
    listBusinesses: (opts) => listBusinesses(ctx, withSharedDeps(opts)),
    getDetail: (businessId, opts) => getBusinessDetail(ctx, businessId, withSharedDeps(opts)),
    getInfo: (businessId, opts) => getBusinessInfo(ctx, businessId, withSharedDeps(opts)),
    getAccountQuality: (businessId, nowMs, opts) => getAccountQuality(ctx, businessId, nowMs, withSharedDeps(opts)),
    loadOverview: (businessId, nowMs, opts) => loadOverview(ctx, businessId, nowMs, withSharedDeps(opts)),
    listUserPagePermissions: (opts) => listUserPagePermissions(ctx, withSharedDeps(opts)),
    listOwnedPages: (businessId, opts) => listOwnedPages(ctx, businessId, withSharedDeps(opts)),
    listDisabledPages: (businessId, opts) => listDisabledPages(ctx, businessId, withSharedDeps(opts)),
    claimPage: (input, opts) => claimPage(ctx, input, withSharedDeps(opts)),
    claimPages: (businessId, pageIds, options, opts) => claimPages(ctx, businessId, pageIds, options, withSharedDeps(opts)),
    removePage: (input, opts) => removePage(ctx, input, withSharedDeps(opts)),
    removePages: (businessId, pageIds, opts) => removePages(ctx, businessId, pageIds, withSharedDeps(opts)),
    assignPageToAgency: (input, opts) => assignPageToAgency(ctx, input, withSharedDeps(opts)),
    createAssetGroup: (input, opts) => createAssetGroup(ctx, input, withSharedDeps(opts)),
    addPagesToAssetGroup: (input, opts) => addPagesToAssetGroup(ctx, input, withSharedDeps(opts)),
    createAssetGroupWithPages: (input, opts) => createAssetGroupWithPages(ctx, input, withSharedDeps(opts)),
    assignUserToAsset: (input, opts) => assignUserToAsset(ctx, input, withSharedDeps(opts)),
    reactivateProfile: (profileId, opts) => reactivateProfile(ctx, profileId, withSharedDeps(opts)),
    renameBusiness: (businessId, newName, opts) => renameBusiness(ctx, businessId, newName, withSharedDeps(opts)),
    addBackupUser: (input, opts) => addBackupUser(ctx, input, withSharedDeps(opts)),
    createBusinessAccount: (input, opts) => createBusinessAccount(ctx, input, withSharedDeps(opts)),
    acceptInvitation: (input, opts) => acceptInvitation(ctx, input, withSharedDeps(opts)),
  };
}
