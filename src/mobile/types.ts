import type { AxiosInstance } from 'axios';
import type FormData from 'form-data';
import type { Logger, ProxyConfig } from '../core/transport/contracts.js';
import type { ResolvedOperation } from '../registry/types.js';
import type { MobileWireProfileOverride } from './profile.js';

export type MobileGraphPurpose = 'none' | 'fetch';
export type MobileRetryPolicy = 'default' | 'never';
export type MobileStopReason = 'auth' | 'http_refusal' | 'rate_limit';
export type MobileErrorClass = 'none' | 'rejected' | 'unknown';
export type MobilePostPrivacy = 'EVERYONE' | 'FRIENDS' | 'ONLY_ME';
export type MobilePhotoAttachment = Readonly<Record<string, unknown>>;

/** Hardware profile entry loaded lazily from an external device catalog JSON file. */
export interface MobileDeviceProfile {
  readonly countrySimBrands: readonly string[] | null;
  readonly brand: string;
  readonly model: string;
}

/** Optional display and carrier overrides for `generateMobileUserAgent`. */
export interface MobileUserAgentOptions {
  readonly carrier?: string;
  readonly density?: number;
  readonly width?: number;
  readonly height?: number;
}

/** Server-supplied RSA public key descriptor for mobile password encryption. */
export interface MobilePasswordKey {
  readonly publicKey: string;
  readonly keyId: number;
}

/** Parameters accepted by `encryptMobilePasswordV1` and `encryptMobilePasswordV2`. */
export interface MobilePasswordEncryptOptions {
  readonly publicKey: string;
  readonly keyId: number;
  readonly password: string;
  readonly version?: number;
  readonly timestamp?: number;
  readonly passwordPrefix?: string;
}

/** Decoded binary envelope produced by mobile password encryption. */
export interface ParsedMobilePasswordEnvelope {
  readonly prefix: string;
  readonly formatVersion: number;
  readonly envelopeVersion: number;
  readonly keyId: number;
  readonly timestamp: number;
  readonly iv: Buffer;
  readonly encryptedSessionKey: Buffer;
  readonly authTag: Buffer;
  readonly ciphertext: Buffer;
}

export interface MobileScreenFunction { readonly key: string; readonly name: string }
export interface MobileScreenState { readonly id?: string; readonly type?: string; readonly key?: string }
export interface MobileScreenEmbeddedPayload { readonly id?: string; readonly hasLayout: boolean }
export interface MobileScreenProp { readonly id?: string; readonly name?: string }

/** Normalized attribution metadata extracted from a screen payload. */
export interface MobileErrorAttribution {
  readonly callsite?: Record<string, unknown>;
  readonly pushPhase?: string;
  readonly version?: string;
  readonly requestId?: string;
  readonly wwwRevision?: number | string;
  readonly raw?: Record<string, unknown>;
}

/** Normalized screen action payload returned by `parseScreenResponse`. */
export interface ParsedScreenResponse {
  readonly mainAction: string | null;
  readonly functions: readonly MobileScreenFunction[];
  readonly states: readonly MobileScreenState[];
  readonly embeddedPayloads: readonly MobileScreenEmbeddedPayload[];
  readonly props: readonly MobileScreenProp[];
  readonly errorAttribution: MobileErrorAttribution | null;
  readonly accessToken: string | null;
  readonly raw: {
    readonly bundleAction: Record<string, unknown>;
    readonly ftCount: number;
    readonly stateCount: number;
    readonly embeddedCount: number;
    readonly propsCount: number;
  };
}

/** Two-factor screen metadata extracted from a login challenge payload. */
export interface TwoFactorFlowContext {
  readonly screenName?: string;
  readonly context?: string;
}

/** Minimal lookup contract satisfied by `OperationRegistry`. */
export interface MobileOperationLookup {
  resolve(operationKey: string): ResolvedOperation;
}

/** Options configuring `MobileHttpClient` and `createMobileClient`. */
export interface MobileClientOptions {
  readonly userAgent?: string;
  readonly locale?: string;
  readonly countryCode?: string;
  readonly proxy?: ProxyConfig;
  readonly signal?: AbortSignal;
  readonly profile?: MobileWireProfileOverride;
  readonly registry?: MobileOperationLookup;
  readonly logger?: Logger;
  readonly axiosInstance?: AxiosInstance;
  readonly retryDelayMs?: number;
}

/** Options for `graphqlCall` and `altGraphqlCall`. */
export interface MobileGraphQLCallOptions {
  readonly url?: string;
  readonly friendlyName?: string;
  readonly callerClass?: string;
  readonly docId?: string;
  readonly clientDocId?: string;
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly analyticsTags?: readonly string[];
  readonly clientTraceId?: string;
  readonly rawBody?: string;
  readonly noGzip?: boolean;
  readonly customHeaders?: Readonly<Record<string, string>>;
  readonly retryPolicy?: 'never';
}

export interface MobileRestCallOptions {
  readonly url: string;
  readonly body: string;
  readonly customHeaders?: Readonly<Record<string, string>>;
  readonly retryPolicy?: 'never';
}

export interface MobileUploadCallOptions {
  readonly url: string;
  readonly formData: FormData;
  readonly customHeaders?: Readonly<Record<string, string>>;
  readonly retryPolicy?: 'never';
}

export interface MobileGetCallOptions {
  readonly url: string;
  readonly customHeaders?: Readonly<Record<string, string>>;
  readonly retryPolicy?: MobileRetryPolicy;
}

export interface MobileBinaryCallOptions {
  readonly url: string;
  readonly data: Buffer;
  readonly customHeaders?: Readonly<Record<string, string>>;
  readonly retryPolicy?: 'never';
}

/** Non-secret snapshot of the per-client stop latch. */
export interface MobileStopState {
  readonly stopped: boolean;
  readonly reason: MobileStopReason | null;
}

export interface MobileCredentials {
  readonly uid: string;
  readonly password: string;
  readonly twoFactorSecret?: string;
}

export interface MobileSessionCookie { readonly name: string; readonly value: string }

export interface MobileLoginResult {
  readonly success: boolean;
  readonly accessToken: string;
  readonly sessionCookies: string;
  readonly error?: string;
}

export interface MobileSessionCookiesResult {
  readonly accessToken: string;
  readonly sessionCookies: string;
}

export interface MobileCurrentUser {
  readonly id?: string;
  readonly name?: string;
  readonly raw: Record<string, unknown>;
}

export interface MobileFriendRequestResult {
  readonly success: boolean;
  readonly response: Record<string, unknown> | null;
  readonly error?: string;
}

/** Cryptographic and filesystem identity captured before uploading a local media file. */
export interface MobileFileIdentity {
  readonly path: string;
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly sha256: string;
}

export interface MobileUploadPhotoInput {
  readonly filePath?: string;
  readonly imageBytes?: Buffer;
  readonly mimeType?: string;
  readonly sourceType?: string;
  readonly composerSessionId?: string;
  readonly maxBytes?: number;
}

export interface MobileUploadPhotoResult {
  readonly success: boolean;
  readonly photoId?: string;
  readonly identity?: MobileFileIdentity;
  readonly error?: string;
}

export interface MobileMediaBatchResult {
  readonly success: boolean;
  readonly attachments: readonly MobilePhotoAttachment[];
  readonly fileIdentities: readonly MobileFileIdentity[];
  readonly unsupported?: 'video';
  readonly error?: string;
}

export interface MobileCleanupOutcome {
  readonly removed: readonly string[];
  readonly skipped: readonly string[];
  readonly failed: readonly string[];
}

export interface MobileCreatePostInput {
  readonly actorId: string;
  readonly message: string;
  readonly privacy?: MobilePostPrivacy;
  readonly rankerRequestId?: string;
  readonly attachments?: readonly MobilePhotoAttachment[];
  readonly mediaPaths?: readonly string[];
  readonly pendingMediaPaths?: readonly string[];
  readonly removeMediaAfterSuccess?: boolean;
  readonly maxMediaBytes?: number;
  readonly composerSessionId?: string;
  readonly registry?: MobileOperationLookup;
}

export type MobileCreatePostResult =
  | { readonly state: 'confirmed'; readonly storyId: string; readonly response: Record<string, unknown>; readonly cleanup?: MobileCleanupOutcome }
  | { readonly state: 'rejected'; readonly error: string; readonly response?: Record<string, unknown> }
  | { readonly state: 'unknown'; readonly reason: 'unrecognized_response' | 'aborted_after_dispatch' | 'session_changed' | 'transport'; readonly response?: Record<string, unknown> };
