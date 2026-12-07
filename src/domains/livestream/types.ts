import type { Logger } from '../../core/transport/contracts.js';

export type BroadcastStatus = 'PREVIEW' | 'PRE_LIVE' | 'LIVE' | 'LIVE_STOPPED' | string;

export type StreamPrivacyBaseState = 'EVERYONE' | 'ALL_FRIENDS' | 'SELF';

export interface CreateBroadcastInput {
  readonly title?: string;
  readonly description?: string;
  readonly targetId?: string;
  readonly actorId?: string;
  readonly privacyBaseState?: StreamPrivacyBaseState;
  readonly enableAutoCaptions?: boolean;
}

export interface BroadcastCreated {
  readonly videoId: string;
  readonly rtmpIngestUrl: string;
  readonly raw: unknown;
}

export interface ReadyBroadcastInput {
  readonly videoId: string;
  readonly actorId?: string;
  readonly maxPolls?: number;
  readonly pollIntervalMs?: number;
}

export interface BroadcastStatusResult {
  readonly videoId: string;
  readonly broadcastStatus: BroadcastStatus;
  readonly isLive: boolean;
  readonly isStopped: boolean;
  readonly raw: unknown;
}

export interface EditBroadcastTitleInput {
  readonly videoId: string;
  readonly title: string;
  readonly actorId?: string;
}

export interface EditBroadcastMetadataInput {
  readonly videoId: string;
  readonly title?: string;
  readonly description?: string;
  readonly actorId?: string;
}

export interface EndBroadcastInput {
  readonly videoId: string;
  readonly actorId?: string;
}

export interface AttachFeaturedLinkInput {
  readonly videoId: string;
  readonly url: string;
}

export interface AttachFeaturedLinkResult {
  readonly videoId: string;
  readonly url: string;
  readonly title: string;
  readonly raw: unknown;
}

export interface SendViewHeartbeatInput {
  readonly videoId: string;
  readonly token?: string;
  readonly sourceId?: string;
  readonly sourceLabel?: string;
  readonly watchDurationMs?: number;
  readonly randomSample?: number;
}

export interface ViewHeartbeatResult {
  readonly ok: boolean;
  readonly token?: string;
  readonly raw: unknown;
}

export interface FfmpegStdinLike {
  readonly writable?: boolean;
  readonly destroyed?: boolean;
  write(chunk: string): boolean;
}

export interface FfmpegCommandLike {
  inputOptions(options: string[]): FfmpegCommandLike;
  outputOptions(options: string[]): FfmpegCommandLike;
  addOption(option: string, value?: string): FfmpegCommandLike;
  output(target: string): FfmpegCommandLike;
  on(event: string, listener: (...args: unknown[]) => void): FfmpegCommandLike;
  run(): void;
  kill(signal?: string): void;
  readonly ffmpegProc?: { readonly stdin?: FfmpegStdinLike | null } | null;
}

export type FfmpegFactory = ((inputPath: string) => FfmpegCommandLike) & {
  setFfmpegPath?: (binaryPath: string) => void;
};

export interface LoadedRtmpPeers {
  readonly ffmpeg: FfmpegFactory;
  readonly ffmpegPath?: string;
}

export interface StartRtmpStreamInput {
  readonly inputPath: string;
  readonly rtmpUrl: string;
  readonly preset?: string;
  readonly videoBitrate?: string;
  readonly audioBitrate?: string;
  readonly logger?: Logger;
  readonly ffmpegFactory?: FfmpegFactory;
  readonly loadPeers?: () => Promise<LoadedRtmpPeers>;
}

export interface RtmpStreamHandle {
  readonly command: FfmpegCommandLike;
  readonly rtmpUrl: string;
  readonly done: Promise<void>;
  isStopped(): boolean;
  stop(graceMs?: number): Promise<void>;
}

export interface BroadcastSessionInput {
  readonly rtmpUrl: string;
  readonly videoId: string;
  readonly inputPath: string;
  readonly title?: string;
  readonly description?: string;
  readonly featuredLinkUrl?: string;
  readonly actorId?: string;
  readonly durationSeconds?: number;
  readonly readyPollIntervalMs?: number;
  readonly maxReadyPolls?: number;
  readonly liveStartPollIntervalMs?: number;
  readonly maxLiveStartPolls?: number;
  readonly monitorIntervalMs?: number;
  readonly maxMonitorPolls?: number;
  readonly ffmpegFactory?: FfmpegFactory;
  readonly loadPeers?: () => Promise<LoadedRtmpPeers>;
}

export interface BroadcastSessionResult {
  readonly videoId: string;
  readonly startedLive: boolean;
  readonly finalStatus: BroadcastStatus;
  readonly autoEnded: boolean;
}
