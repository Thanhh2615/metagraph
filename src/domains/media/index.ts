import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import { receiveVideoUpload, startVideoUpload, transferVideoBytes } from './chunk-transfer.js';
import { DEFAULT_MAX_MEDIA_BYTES, parseMediaCaptionSpec, readSafeMediaFile } from './file-guard.js';
import {
  toBusinessPhotoAttachments,
  toPhotoAttachments,
  uploadCheckpointMedia,
  uploadPhoto,
  uploadPhotos,
} from './photo-uploader.js';
import type {
  CheckpointMediaUploadResult,
  CopyrightPrecheckOptions,
  CopyrightPrecheckResult,
  DownloadedMedia,
  DownloadMediaOptions,
  ResolveRedirectOptions,
  UploadCheckpointMediaInput,
  UploadedPhoto,
  UploadedVideo,
  UploadPhotoInput,
  UploadVideoInput,
  VideoReceiveOptions,
  VideoTransferOptions,
  VideoTransferReceipt,
  VideoUploadSession,
  VideoUploadStartOptions,
} from './types.js';
import {
  checkCopyrightPrecheck,
  downloadMediaFromUrl,
  isMediaUrlExpired,
  resolveRedirectUrl,
  toBusinessVideoAttachments,
  toVideoAttachments,
  uploadVideo,
} from './video-uploader.js';

export type {
  CheckpointMediaUploadResult,
  CopyrightPrecheckOptions,
  CopyrightPrecheckResult,
  DownloadedMedia,
  DownloadMediaOptions,
  MediaAttachment,
  MediaFileGuardOptions,
  MediaKind,
  PhotoUploadTarget,
  ResolveRedirectOptions,
  SafeMediaFile,
  UploadCheckpointMediaInput,
  UploadedPhoto,
  UploadedVideo,
  UploadPhotoInput,
  UploadVideoInput,
  VideoReceiveOptions,
  VideoTransferOptions,
  VideoTransferProgress,
  VideoTransferReceipt,
  VideoUploadEntryPoint,
  VideoUploadFrom,
  VideoUploadKind,
  VideoUploadSession,
  VideoUploadSource,
  VideoUploadStartOptions,
} from './types.js';
export { DEFAULT_MAX_MEDIA_BYTES, parseMediaCaptionSpec, readSafeMediaFile };
export {
  toBusinessPhotoAttachments,
  toPhotoAttachments,
  uploadCheckpointMedia,
  uploadPhoto,
  uploadPhotos,
};
export { receiveVideoUpload, startVideoUpload, transferVideoBytes };
export {
  checkCopyrightPrecheck,
  downloadMediaFromUrl,
  isMediaUrlExpired,
  resolveRedirectUrl,
  toBusinessVideoAttachments,
  toVideoAttachments,
  uploadVideo,
};

/** Bound facade exposing all media security, upload, transfer, and download operations. */
export interface MediaDomain {
  readSafeMediaFile: typeof readSafeMediaFile;
  uploadPhoto(input: UploadPhotoInput, callOpts?: DomainCallOptions): Promise<UploadedPhoto>;
  uploadPhotos(inputs: readonly UploadPhotoInput[], callOpts?: DomainCallOptions): Promise<UploadedPhoto[]>;
  uploadCheckpointMedia(input: UploadCheckpointMediaInput, callOpts?: DomainCallOptions): Promise<CheckpointMediaUploadResult>;
  startVideoUpload(options: VideoUploadStartOptions, callOpts?: DomainCallOptions): Promise<VideoUploadSession>;
  transferVideoBytes(session: VideoUploadSession, bytes: Buffer, options?: VideoTransferOptions, callOpts?: DomainCallOptions): Promise<VideoTransferReceipt>;
  receiveVideoUpload(session: VideoUploadSession, receiptHandle: string, options?: VideoReceiveOptions): Promise<string>;
  uploadVideo(input: UploadVideoInput, callOpts?: DomainCallOptions): Promise<UploadedVideo>;
  checkCopyrightPrecheck(videoId: string, options?: CopyrightPrecheckOptions, callOpts?: DomainCallOptions): Promise<CopyrightPrecheckResult>;
  downloadMediaFromUrl(url: string, options: DownloadMediaOptions): Promise<DownloadedMedia>;
  resolveRedirectUrl(url: string, options?: ResolveRedirectOptions): Promise<string>;
  isMediaUrlExpired: typeof isMediaUrlExpired;
}

/** Creates a `DomainContext`-bound `MediaDomain` instance. */
export function createMediaDomain(ctx: DomainContext): MediaDomain {
  return {
    readSafeMediaFile,
    uploadPhoto: (input, callOpts) => uploadPhoto(ctx, input, callOpts),
    uploadPhotos: (inputs, callOpts) => uploadPhotos(ctx, inputs, callOpts),
    uploadCheckpointMedia: (input, callOpts) => uploadCheckpointMedia(ctx, input, callOpts),
    startVideoUpload: (options, callOpts) => startVideoUpload(ctx, options, callOpts),
    transferVideoBytes: (session, bytes, options, callOpts) => transferVideoBytes(ctx, session, bytes, options, callOpts),
    receiveVideoUpload: (session, receiptHandle, options) => receiveVideoUpload(ctx, session, receiptHandle, options),
    uploadVideo: (input, callOpts) => uploadVideo(ctx, input, callOpts),
    checkCopyrightPrecheck: (videoId, options, callOpts) => checkCopyrightPrecheck(ctx, videoId, options, callOpts),
    downloadMediaFromUrl: (url, options) => downloadMediaFromUrl(ctx, url, options),
    resolveRedirectUrl: (url, options) => resolveRedirectUrl(ctx, url, options),
    isMediaUrlExpired,
  };
}
