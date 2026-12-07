import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import {
  attachFeaturedLink,
  createBroadcast,
  editBroadcastMetadata,
  editBroadcastTitle,
  endBroadcast,
  getBroadcastStatus,
  readyBroadcast,
  sendViewHeartbeat,
  startBroadcastSession,
} from './broadcast.js';
import { startRtmpStream, stopStream } from './rtmp-streamer.js';
import type {
  AttachFeaturedLinkInput,
  BroadcastSessionInput,
  CreateBroadcastInput,
  EditBroadcastMetadataInput,
  EditBroadcastTitleInput,
  EndBroadcastInput,
  ReadyBroadcastInput,
  RtmpStreamHandle,
  SendViewHeartbeatInput,
  StartRtmpStreamInput,
} from './types.js';

export * from './types.js';
export {
  attachFeaturedLink,
  createBroadcast,
  editBroadcastMetadata,
  editBroadcastTitle,
  endBroadcast,
  getBroadcastStatus,
  readyBroadcast,
  sendViewHeartbeat,
  startBroadcastSession,
} from './broadcast.js';
export { startRtmpStream, stopStream } from './rtmp-streamer.js';

/** Creates a bound livestream domain client wrapping broadcast mutations, heartbeats, and RTMP sessions. */
export function createLivestreamDomain(ctx: DomainContext) {
  return {
    create: (input?: CreateBroadcastInput, opts?: DomainCallOptions) => createBroadcast(ctx, input, opts),
    ready: (input: ReadyBroadcastInput, opts?: DomainCallOptions) => readyBroadcast(ctx, input, opts),
    status: (videoId: string, opts?: DomainCallOptions) => getBroadcastStatus(ctx, videoId, opts),
    editTitle: (input: EditBroadcastTitleInput, opts?: DomainCallOptions) => editBroadcastTitle(ctx, input, opts),
    editMetadata: (input: EditBroadcastMetadataInput, opts?: DomainCallOptions) =>
      editBroadcastMetadata(ctx, input, opts),
    attachFeaturedLink: (input: AttachFeaturedLinkInput, opts?: DomainCallOptions) =>
      attachFeaturedLink(ctx, input, opts),
    end: (input: EndBroadcastInput, opts?: DomainCallOptions) => endBroadcast(ctx, input, opts),
    sendViewHeartbeat: (input: SendViewHeartbeatInput, opts?: DomainCallOptions) =>
      sendViewHeartbeat(ctx, input, opts),
    startRtmpStream: (input: StartRtmpStreamInput) => startRtmpStream(input),
    stopStream: (handle: RtmpStreamHandle, graceMs?: number) => stopStream(handle, graceMs),
    startBroadcastSession: (input: BroadcastSessionInput, opts?: DomainCallOptions) =>
      startBroadcastSession(ctx, input, opts),
  };
}
