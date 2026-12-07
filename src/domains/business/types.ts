import type { DomainCallOptions } from '../_shared/context.js';
import type { MailInbox } from '../../core/transport/contracts.js';

/** Token scopes managed by `BusinessTokenStore`. */
export type BusinessTokenScope = 'business' | 'ads';

/** Options controlling `BusinessTokenStore.getToken`. */
export interface BusinessTokenRequest {
  readonly businessId?: string;
  readonly scope?: BusinessTokenScope;
  readonly forceRefresh?: boolean;
  readonly signal?: AbortSignal;
}

/** Resolved scoped token entry cached inside `BusinessTokenStore`. */
export interface BusinessTokenEntry {
  readonly token: string;
  readonly scope: BusinessTokenScope;
  readonly businessId?: string;
  readonly fetchedAt: number;
  readonly expiresAt: number;
}

/** Options configuring `BusinessTokenStore`. */
export interface BusinessTokenStoreOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
}

/** Graph API authentication placement mode supported by `BusinessGraphClient`. */
export type GraphAuthMode = 'bearer' | 'query';

/** Target host origin selector supported by `BusinessGraphClient`. */
export type GraphOriginKind = 'graph' | 'altGraph' | 'adsGraph';

/** Request options accepted by `BusinessGraphClient.get/post/delete/getAll`. */
export interface GraphClientCallOptions {
  readonly version?: string;
  readonly origin?: GraphOriginKind;
  readonly authMode?: GraphAuthMode;
  readonly accessToken?: string;
  readonly businessId?: string;
  readonly scope?: BusinessTokenScope;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly body?: Readonly<Record<string, unknown>> | string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly maxPages?: number;
  readonly signal?: AbortSignal;
}

/** Neutral account-quality status classification produced by `summarizeAccountQuality`. */
export type AccountQualityStatus =
  | 'active'
  | 'restricted_limited'
  | 'restricted_appealable'
  | 'permanently_disabled'
  | 'unknown';

/** Structured summary produced by `summarizeAccountQuality`. */
export interface AccountQualitySummary {
  readonly status: AccountQualityStatus;
  readonly businessId?: string;
  readonly restrictedAtMs?: number;
  readonly restrictedAtIso?: string;
  readonly appealDeadlineMs?: number;
  readonly appealDeadlineIso?: string;
  readonly appealDaysRemaining?: number;
  readonly appealExpired?: boolean;
  readonly issueCount: number;
  readonly signals: readonly string[];
  readonly scannedCount: number;
  readonly truncated: boolean;
  readonly raw: unknown;
}

/** Business Manager account summary returned by `listBusinesses` and `getBusinessDetail`. */
export interface BusinessAccountSummary {
  readonly id: string;
  readonly name: string;
  readonly verificationStatus?: string | null;
  readonly twoFactorType?: string | null;
  readonly primaryPageId?: string;
  readonly primaryPageName?: string;
  readonly adAccountCreationLimit?: number | null;
  readonly businessUserCount?: number | null;
  readonly createdTime?: string;
  readonly raw: unknown;
}

/** Owned or disabled page asset entry inside Business Manager. */
export interface BusinessAssetPage {
  readonly id: string;
  readonly name?: string;
  readonly pictureUrl?: string;
  readonly accessStatus?: string;
  readonly tasks?: readonly string[];
  readonly raw: unknown;
}

/** User-level page permission record returned by `listUserPagePermissions`. */
export interface UserPagePermissionEntry {
  readonly id: string;
  readonly name?: string;
  readonly tasks: readonly string[];
  readonly category?: string;
  readonly raw: unknown;
}

/** Aggregated overview payload returned by `loadBusinessOverview`. */
export interface BusinessOverviewResult {
  readonly actorId?: string;
  readonly businessId: string;
  readonly info?: BusinessAccountSummary;
  readonly detail?: BusinessAccountSummary;
  readonly ownedPages: readonly BusinessAssetPage[];
  readonly disabledPages: readonly BusinessAssetPage[];
  readonly quality?: AccountQualitySummary;
  readonly raw: unknown;
}

/** Execution channel selector for page claiming. */
export type ClaimPageMode = 'api' | 'suite';

/** Input payload for `claimPage` and `claimPages`. */
export interface ClaimPageInput {
  readonly businessId: string;
  readonly pageId: string;
  readonly mode?: ClaimPageMode;
  readonly verificationCode?: string;
  readonly pollEmailOtp?: boolean;
  readonly pollIntervalMs?: number;
  readonly maxPolls?: number;
  readonly mailInbox?: MailInbox;
}

/** Input payload for `removePage` and `removePages`. */
export interface RemovePageFromBusinessInput {
  readonly businessId: string;
  readonly pageId: string;
}

/** Input payload for `assignPageToAgency`. */
export interface AssignPageToAgencyInput {
  readonly businessId: string;
  readonly pageId: string;
  readonly agencyId: string;
  readonly permittedTasks?: readonly string[];
}

/** Input payload for `createAssetGroup` and `createAssetGroupWithPages`. */
export interface CreateAssetGroupInput {
  readonly businessId: string;
  readonly name: string;
  readonly pageIds?: readonly string[];
}

/** Input payload for `addPagesToAssetGroup`. */
export interface AddPagesToAssetGroupInput {
  readonly assetGroupId: string;
  readonly pageIds: readonly string[];
}

/** Input payload for `assignUserToAsset`. */
export interface AssignUserToAssetInput {
  readonly businessId: string;
  readonly userId: string;
  readonly assetId: string;
  readonly tasks?: readonly string[];
}

/** Input payload for `addBackupUser`. */
export interface AddBackupUserInput {
  readonly businessId: string;
  readonly email: string;
  readonly role?: 'ADMIN' | 'EMPLOYEE';
  readonly useAdsFallback?: boolean;
}

/** Input payload for `createBusinessAccount`. */
export interface CreateBusinessInput {
  readonly name: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly vertical?: string;
}

/** Input payload for `acceptInvitation`. */
export interface AcceptBusinessInvitationInput {
  readonly tokenOrUrl: string;
  readonly userId?: string;
  readonly password?: string;
}

/** Generic Business Manager mutation outcome envelope. */
export interface BusinessMutationResult {
  readonly success: boolean;
  readonly id?: string;
  readonly message?: string;
  readonly twoFactorRequired?: boolean;
  readonly raw: unknown;
}

/** Shared call options passed across `business` domain operations. */
export interface BusinessCallOptions extends DomainCallOptions {
  readonly accessToken?: string;
}
