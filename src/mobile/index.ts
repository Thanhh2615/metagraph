import type { ProxyConfig } from '../core/transport/contracts.js';
import { getCurrentUser } from './account.js';
import { fetchPasswordKey, getSessionCookies, loginRestFlow, loginScreenFlow, switchProfile } from './auth.js';
import { classifyMobileErrors, MobileHttpClient, parseMobileFrames } from './client.js';
import { generateMobileUserAgent, loadDeviceCatalog, pickRandomDevice } from './device-catalog.js';
import { sendFriendRequest } from './friends.js';
import { encryptMobilePasswordV1, encryptMobilePasswordV2, parseMobilePasswordEnvelope } from './password-crypto.js';
import { cleanupVerifiedMedia, createPersonalPost, getRankerRequestId } from './posts.js';
import { DEFAULT_MOBILE_PROFILE, mergeMobileProfile, resolveMobileOperation, type MobileWireProfile, type MobileWireProfileOverride } from './profile.js';
import { extractActionName, extractScreenActionString, extractTwoFactorContext, parseScreenResponse } from './screen-parser.js';
import type {
  MobileBinaryCallOptions,
  MobileCleanupOutcome,
  MobileClientOptions,
  MobileCreatePostInput,
  MobileCreatePostResult,
  MobileCredentials,
  MobileCurrentUser,
  MobileDeviceProfile,
  MobileErrorAttribution,
  MobileErrorClass,
  MobileFileIdentity,
  MobileFriendRequestResult,
  MobileGetCallOptions,
  MobileGraphPurpose,
  MobileGraphQLCallOptions,
  MobileLoginResult,
  MobileMediaBatchResult,
  MobileOperationLookup,
  MobilePasswordEncryptOptions,
  MobilePasswordKey,
  MobilePhotoAttachment,
  MobilePostPrivacy,
  MobileRestCallOptions,
  MobileRetryPolicy,
  MobileScreenEmbeddedPayload,
  MobileScreenFunction,
  MobileScreenProp,
  MobileScreenState,
  MobileSessionCookie,
  MobileSessionCookiesResult,
  MobileStopReason,
  MobileStopState,
  MobileUploadCallOptions,
  MobileUploadPhotoInput,
  MobileUploadPhotoResult,
  MobileUserAgentOptions,
  ParsedMobilePasswordEnvelope,
  ParsedScreenResponse,
  TwoFactorFlowContext,
} from './types.js';
import {
  captureSafeMediaFile,
  connectVideoUploadServer,
  hasSymlinkAncestor,
  uploadPhoto,
  uploadPhotoBatch,
  uploadVideoChunk,
  uploadVideoComplete,
  uploadVideoStart,
  uploadVideoTransfer,
  type MobileUploadVideoResult,
  type MobileVideoChunkOptions,
  type MobileVideoChunkResult,
  type MobileVideoConnectOptions,
  type MobileVideoConnectResult,
  type MobileVideoMetadata,
  type MobileVideoStartOptions,
  type MobileVideoStartResult,
  type MobileVideoTransferOptions,
  type MobileVideoTransferResult,
} from './upload.js';

/** High-level mobile client facade binding `MobileHttpClient` with neutral domain modules. */
export interface MobileClient {
  readonly http: MobileHttpClient;
  setAccessToken(accessToken: string | null): void;
  getStopState(): MobileStopState;
  captureSessionGuard(): () => boolean;
  isSignalAborted(): boolean;
  getUserAgent(): string;
  setUserAgent(userAgent: string): void;
  setProxyConfig(proxy?: ProxyConfig): void;
  getProfile(): MobileWireProfile;
  readonly auth: {
    fetchPasswordKey(options?: { readonly deviceId?: string }): Promise<MobilePasswordKey>;
    loginScreenFlow(credentials: MobileCredentials, registry?: MobileOperationLookup): Promise<MobileLoginResult>;
    loginRestFlow(credentials: MobileCredentials): Promise<MobileLoginResult>;
    getSessionCookies(profileId: string, registry?: MobileOperationLookup): Promise<MobileSessionCookiesResult | null>;
    switchProfile(profileId: string, registry?: MobileOperationLookup): Promise<Record<string, unknown> | null>;
  };
  readonly account: {
    getCurrentUser(registry?: MobileOperationLookup): Promise<MobileCurrentUser | null>;
  };
  readonly friends: {
    sendFriendRequest(
      actorId: string,
      targetUid: string,
      options?: { readonly clientMutationId?: string; readonly registry?: MobileOperationLookup },
    ): Promise<MobileFriendRequestResult>;
  };
  readonly upload: {
    uploadPhoto(input: MobileUploadPhotoInput): Promise<MobileUploadPhotoResult>;
    uploadPhotoBatch(
      filePaths: readonly string[],
      options?: { readonly maxBytes?: number; readonly sourceType?: string },
    ): Promise<MobileMediaBatchResult>;
    uploadVideoStart(options: MobileVideoStartOptions): Promise<MobileVideoStartResult>;
    connectVideoUploadServer(options: MobileVideoConnectOptions): Promise<MobileVideoConnectResult>;
    uploadVideoChunk(options: MobileVideoChunkOptions): Promise<MobileVideoChunkResult>;
    uploadVideoTransfer(options: MobileVideoTransferOptions): Promise<MobileVideoTransferResult>;
    uploadVideoComplete(
      userId: string,
      videoPath: string,
      options?: { readonly maxBytes?: number; readonly metadata?: MobileVideoMetadata },
    ): Promise<MobileUploadVideoResult>;
  };
  readonly posts: {
    getRankerRequestId(registry?: MobileOperationLookup): Promise<string | null>;
    createPersonalPost(input: MobileCreatePostInput): Promise<MobileCreatePostResult>;
    cleanupVerifiedMedia(
      identities: readonly MobileFileIdentity[],
      pendingPaths?: readonly string[],
    ): Promise<MobileCleanupOutcome>;
  };
}

/** Creates a `MobileClient` facade bound to a dedicated `MobileHttpClient` and optional `OperationRegistry`. */
export function createMobileClient(options?: MobileClientOptions): MobileClient {
  const http = new MobileHttpClient(options);
  const defaultRegistry = options?.registry;

  return {
    http,
    setAccessToken: (token) => http.setAccessToken(token),
    getStopState: () => http.getStopState(),
    captureSessionGuard: () => http.captureSessionGuard(),
    isSignalAborted: () => http.isSignalAborted(),
    getUserAgent: () => http.getUserAgent(),
    setUserAgent: (ua) => http.setUserAgent(ua),
    setProxyConfig: (proxy) => http.setProxyConfig(proxy),
    getProfile: () => http.getProfile(),
    auth: {
      fetchPasswordKey: (opts) => fetchPasswordKey(http, opts),
      loginScreenFlow: (credentials, reg) => loginScreenFlow(http, credentials, reg ?? defaultRegistry),
      loginRestFlow: (credentials) => loginRestFlow(http, credentials),
      getSessionCookies: (profileId, reg) => getSessionCookies(http, profileId, reg ?? defaultRegistry),
      switchProfile: (profileId, reg) => switchProfile(http, profileId, reg ?? defaultRegistry),
    },
    account: {
      getCurrentUser: (reg) => getCurrentUser(http, reg ?? defaultRegistry),
    },
    friends: {
      sendFriendRequest: (actorId, targetUid, opts) => {
        const registry = opts?.registry ?? defaultRegistry;
        return sendFriendRequest(http, actorId, targetUid, {
          ...(opts?.clientMutationId !== undefined ? { clientMutationId: opts.clientMutationId } : {}),
          ...(registry !== undefined ? { registry } : {}),
        });
      },
    },
    upload: {
      uploadPhoto: (input) => uploadPhoto(http, input),
      uploadPhotoBatch: (filePaths, opts) => uploadPhotoBatch(http, filePaths, opts),
      uploadVideoStart: (opts) => uploadVideoStart(http, opts),
      connectVideoUploadServer: (opts) => connectVideoUploadServer(http, opts),
      uploadVideoChunk: (opts) => uploadVideoChunk(http, opts),
      uploadVideoTransfer: (opts) => uploadVideoTransfer(http, opts),
      uploadVideoComplete: (userId, videoPath, opts) => uploadVideoComplete(http, userId, videoPath, opts),
    },
    posts: {
      getRankerRequestId: (reg) => getRankerRequestId(http, reg ?? defaultRegistry),
      createPersonalPost: (input) => {
        const registry = input.registry ?? defaultRegistry;
        return createPersonalPost(http, {
          ...input,
          ...(registry !== undefined ? { registry } : {}),
        });
      },
      cleanupVerifiedMedia: (identities, pendingPaths) =>
        cleanupVerifiedMedia(identities, pendingPaths, http.captureSessionGuard()),
    },
  };
}

export {
  captureSafeMediaFile,
  classifyMobileErrors,
  cleanupVerifiedMedia,
  connectVideoUploadServer,
  createPersonalPost,
  DEFAULT_MOBILE_PROFILE,
  encryptMobilePasswordV1,
  encryptMobilePasswordV2,
  extractActionName,
  extractScreenActionString,
  extractTwoFactorContext,
  fetchPasswordKey,
  generateMobileUserAgent,
  getCurrentUser,
  getRankerRequestId,
  getSessionCookies,
  hasSymlinkAncestor,
  loadDeviceCatalog,
  loginRestFlow,
  loginScreenFlow,
  mergeMobileProfile,
  MobileHttpClient,
  parseMobileFrames,
  parseMobilePasswordEnvelope,
  parseScreenResponse,
  pickRandomDevice,
  resolveMobileOperation,
  sendFriendRequest,
  switchProfile,
  uploadPhoto,
  uploadPhotoBatch,
  uploadVideoChunk,
  uploadVideoComplete,
  uploadVideoStart,
  uploadVideoTransfer,
};

export type {
  MobileBinaryCallOptions,
  MobileCleanupOutcome,
  MobileClientOptions,
  MobileCreatePostInput,
  MobileCreatePostResult,
  MobileCredentials,
  MobileCurrentUser,
  MobileDeviceProfile,
  MobileErrorAttribution,
  MobileErrorClass,
  MobileFileIdentity,
  MobileFriendRequestResult,
  MobileGetCallOptions,
  MobileGraphPurpose,
  MobileGraphQLCallOptions,
  MobileLoginResult,
  MobileMediaBatchResult,
  MobileOperationLookup,
  MobilePasswordEncryptOptions,
  MobilePasswordKey,
  MobilePhotoAttachment,
  MobilePostPrivacy,
  MobileRestCallOptions,
  MobileRetryPolicy,
  MobileScreenEmbeddedPayload,
  MobileScreenFunction,
  MobileScreenProp,
  MobileScreenState,
  MobileSessionCookie,
  MobileSessionCookiesResult,
  MobileStopReason,
  MobileStopState,
  MobileUploadCallOptions,
  MobileUploadPhotoInput,
  MobileUploadPhotoResult,
  MobileUploadVideoResult,
  MobileUserAgentOptions,
  MobileVideoChunkOptions,
  MobileVideoChunkResult,
  MobileVideoConnectOptions,
  MobileVideoConnectResult,
  MobileVideoMetadata,
  MobileVideoStartOptions,
  MobileVideoStartResult,
  MobileVideoTransferOptions,
  MobileVideoTransferResult,
  MobileWireProfile,
  MobileWireProfileOverride,
  ParsedMobilePasswordEnvelope,
  ParsedScreenResponse,
  TwoFactorFlowContext,
};
