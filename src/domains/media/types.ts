/** Supported media upload categories. */
export type MediaKind = 'image' | 'video';

/** Destination surface for photo upload requests. */
export type PhotoUploadTarget = 'feed' | 'comment' | 'business';

/** Supported upload sources for step-1 video session initialization. */
export type VideoUploadSource = 'composer' | 'reel_composer' | 'comment';

/** Supported entry-point tags for video upload sessions. */
export type VideoUploadEntryPoint = 'feed' | 'permalink' | 'feed_story';

/** Supported composer surfaces for video uploader configuration lookup. */
export type VideoUploadFrom = 'feed' | 'timeline' | 'group' | 'feed_story';

/** Supported high-level video upload orchestration kinds. */
export type VideoUploadKind = 'post' | 'reel' | 'comment';

/** Security and validation options enforced by `readSafeMediaFile`. */
export interface MediaFileGuardOptions {
  readonly maxBytes?: number;
  readonly allowedMimePrefixes?: readonly string[];
  readonly allowEmpty?: boolean;
}

/** Verified in-memory representation of a regular local media file. */
export interface SafeMediaFile {
  readonly path: string;
  readonly fileName: string;
  readonly extension: string;
  readonly mimeType: string;
  readonly size: number;
  readonly sha256: string;
  readonly bytes: Buffer;
}

/** Input parameters for uploading a photo attachment. */
export interface UploadPhotoInput {
  readonly filePath: string;
  readonly target?: PhotoUploadTarget;
  readonly caption?: string;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** When `true` and `ctx.page` is present, attempts browser XHR upload first and falls back to HTTP multipart. */
  readonly useBrowserUpload?: boolean;
}

/** Normalized result returned after uploading a photo. */
export interface UploadedPhoto {
  readonly photoId: string;
  readonly imageUrl?: string;
  readonly mimeType: string;
  readonly size: number;
  readonly sha256: string;
  readonly target: PhotoUploadTarget;
  readonly caption?: string;
}

/** Input parameters for uploading checkpoint verification media. */
export interface UploadCheckpointMediaInput {
  readonly filePath: string;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** Result returned by `uploadCheckpointMedia`. */
export interface CheckpointMediaUploadResult {
  readonly handle: string;
  readonly mimeType: string;
  readonly size: number;
  readonly sha256: string;
}

/** Options for step-1 resumable video upload initialization. */
export interface VideoUploadStartOptions {
  readonly size: number;
  readonly extension: string;
  readonly source?: VideoUploadSource;
  readonly entryPoint?: VideoUploadEntryPoint;
  readonly targetId?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** Session metadata produced by `startVideoUpload` and consumed by transfer/receive steps. */
export interface VideoUploadSession {
  readonly videoId: string;
  readonly sessionId: string;
  readonly waterfallId: string;
  readonly size: number;
  readonly extension: string;
  readonly targetId: string;
  readonly source: VideoUploadSource;
  readonly entryPoint: VideoUploadEntryPoint;
  readonly transferQueryParams: string;
  readonly cookieHeader: string;
}

/** Progress notification emitted during binary video upload transfer. */
export interface VideoTransferProgress {
  readonly loadedBytes: number;
  readonly totalBytes: number;
  readonly percent: number;
}

/** Options controlling step-2 handshake + binary video byte transfer. */
export interface VideoTransferOptions {
  readonly fileName?: string;
  readonly mimeType?: string;
  readonly uploadFrom?: VideoUploadFrom;
  readonly resumableServiceOrigin?: string;
  readonly maxAttempts?: number;
  readonly handshakeDelayMs?: number;
  readonly retryDelayMs?: number;
  readonly timeoutMs?: number;
  readonly onProgress?: (progress: VideoTransferProgress) => void;
  readonly signal?: AbortSignal;
}

/** Receipt returned by `transferVideoBytes` for step-3 finalization. */
export interface VideoTransferReceipt {
  readonly handle: string;
  readonly attempts: number;
  readonly transferUrl: string;
}

/** Options for step-3 resumable video upload completion. */
export interface VideoReceiveOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** Options for copyright precheck polling after video upload. */
export interface CopyrightPrecheckOptions {
  readonly pollIntervalMs?: number;
  readonly maxPolls?: number;
  readonly signal?: AbortSignal;
}

/** Outcome returned by `checkCopyrightPrecheck`. */
export interface CopyrightPrecheckResult {
  readonly status: 'clear' | 'warning' | 'pending';
  readonly percentage: number;
  readonly hasEarlyViolation: boolean;
}

/** End-to-end input parameters for `uploadVideo`. */
export interface UploadVideoInput {
  readonly filePath: string;
  readonly kind?: VideoUploadKind;
  readonly publishCommentAttachment?: boolean;
  readonly maxBytes?: number;
  readonly maxAttempts?: number;
  readonly handshakeDelayMs?: number;
  readonly retryDelayMs?: number;
  readonly timeoutMs?: number;
  readonly precheck?: CopyrightPrecheckOptions | false;
  readonly onProgress?: (progress: VideoTransferProgress) => void;
  readonly signal?: AbortSignal;
}

/** Result returned by `uploadVideo`. */
export interface UploadedVideo {
  readonly videoId: string;
  readonly kind: VideoUploadKind;
  readonly mimeType: string;
  readonly size: number;
  readonly sha256: string;
  readonly copyright?: CopyrightPrecheckResult;
}

/** Options for `downloadMediaFromUrl`. */
export interface DownloadMediaOptions {
  readonly targetDir: string;
  readonly filePrefix?: string;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Optional retry-once callback invoked when the media URL is expired or download fails. */
  readonly refreshUrl?: () => Promise<string | undefined>;
}

/** Options for `uploadAttachmentsWithRefresh`. */
export interface UploadAttachmentsRefreshOptions<T> {
  readonly refreshUrls?: () => Promise<readonly string[]>;
  readonly nowMs?: number;
  readonly expiryBufferMs?: number;
  readonly isEmpty?: (result: T) => boolean;
}

/** Result returned by `downloadMediaFromUrl`. */
export interface DownloadedMedia {
  readonly path: string;
  readonly mimeType: string;
  readonly size: number;
  readonly sha256: string;
  readonly finalUrl: string;
}

/** Options for `resolveRedirectUrl`. */
export interface ResolveRedirectOptions {
  readonly maxHops?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** Structured GraphQL composer attachment object emitted by media attachment builders. */
export type MediaAttachment = Readonly<Record<string, unknown>>;
