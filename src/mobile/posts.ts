import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, realpath, unlink } from 'node:fs/promises';
import { isRecord, readString } from '../core/utils/guard.js';
import { parseMediaCaptionSpec } from '../domains/media/file-guard.js';
import type { MobileHttpClient } from './client.js';
import { resolveMobileOperation } from './profile.js';
import { classifyMobileErrors } from './screen-parser.js';
import type {
  MobileCleanupOutcome,
  MobileCreatePostInput,
  MobileCreatePostResult,
  MobileFileIdentity,
  MobileOperationLookup,
  MobilePhotoAttachment,
  MobilePostPrivacy,
} from './types.js';
import { hasSymlinkAncestor, uploadPhotoBatch } from './upload.js';

const POSITIVE_DECIMAL_UID = /^[1-9]\d*$/;
const ALLOWED_PRIVACY: ReadonlySet<MobilePostPrivacy> = new Set(['EVERYONE', 'FRIENDS', 'ONLY_ME']);

async function resolvePendingCanonicalPaths(pendingPaths?: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const raw of pendingPaths ?? []) {
    try {
      const { filePath } = parseMediaCaptionSpec(raw);
      out.add(await realpath(filePath));
    } catch {
      // Missing pending paths cannot be reused.
    }
  }
  return out;
}

async function matchesFileIdentity(identity: MobileFileIdentity): Promise<boolean> {
  if (await hasSymlinkAncestor(identity.path)) return false;
  if ((await realpath(identity.path)) !== identity.path) return false;
  const stat = await lstat(identity.path);
  const statMatches =
    !stat.isSymbolicLink() &&
    stat.isFile() &&
    stat.dev === identity.dev &&
    stat.ino === identity.ino &&
    stat.size === identity.size &&
    stat.mtimeMs === identity.mtimeMs &&
    stat.ctimeMs === identity.ctimeMs;
  if (!statMatches) return false;
  const handle = await open(identity.path, 'r');
  try {
    const fdStat = await handle.stat();
    if (!fdStat.isFile() || fdStat.size !== identity.size) return false;
    const bytes = await handle.readFile();
    const digest = createHash('sha256').update(bytes).digest('hex');
    return digest === identity.sha256;
  } finally {
    await handle.close();
  }
}

async function tryUnlinkVerifiedFile(
  identity: MobileFileIdentity,
  guard?: () => boolean,
): Promise<'removed' | 'skipped' | 'failed' | 'stopped'> {
  try {
    if (!(await matchesFileIdentity(identity))) return 'skipped';
    if (guard !== undefined && !guard()) return 'stopped';
    await unlink(identity.path);
    return 'removed';
  } catch {
    return 'failed';
  }
}

/**
 * Deletes uploaded local media files ONLY when canonical path, non-symlink ancestors,
 * filesystem `dev`/`ino`/`size`/`mtimeMs`/`ctimeMs`, and SHA-256 digest still match `identity`,
 * and the file is not referenced by `pendingPaths`.
 */
export async function cleanupVerifiedMedia(
  identities: readonly MobileFileIdentity[],
  pendingPaths?: readonly string[],
  guard?: () => boolean,
): Promise<MobileCleanupOutcome> {
  const pending = await resolvePendingCanonicalPaths(pendingPaths);
  const seen = new Set<string>();
  const removed: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];

  for (const identity of identities) {
    if (guard !== undefined && !guard()) break;
    if (seen.has(identity.path)) continue;
    seen.add(identity.path);
    if (pending.has(identity.path)) {
      skipped.push(identity.path);
      continue;
    }
    const status = await tryUnlinkVerifiedFile(identity, guard);
    if (status === 'stopped') break;
    if (status === 'removed') removed.push(identity.path);
    else if (status === 'skipped') skipped.push(identity.path);
    else failed.push(identity.path);
  }
  return { removed, skipped, failed };
}

/** Fetches `ranker_request_id` before publishing a mobile composer story. */
export async function getRankerRequestId(
  client: MobileHttpClient,
  registry?: MobileOperationLookup,
): Promise<string | null> {
  const guard = client.captureSessionGuard();
  if (!guard()) return null;
  const op = resolveMobileOperation('mobile.getRankerSprouts', registry);
  try {
    const frames = await client.graphqlCall({
      ...op,
      noGzip: true,
      analyticsTags: ['GraphServices'],
      variables: {
        surfaces_args: {
          surfaces: [
            'UNDIRECTED_FEED_COMPOSER',
            'UNDIRECTED_GROUPS_COMPOSER',
            'UNDIRECTED_PAGES_COMPOSER',
          ],
        },
      },
    });
    const first = frames[0];
    if (!guard() || first === undefined || classifyMobileErrors(first) !== 'none') return null;
    const data = first['data'];
    const sprouts = isRecord(data) ? data['sprouts_surfaces'] : undefined;
    const rankerId = isRecord(sprouts) ? readString(sprouts, 'ranker_request_id')?.trim() : undefined;
    return rankerId || null;
  } catch {
    return null;
  }
}

function extractStoryId(frame: Record<string, unknown>): string | null {
  const data = frame['data'];
  if (!isRecord(data) || !isRecord(data['story_create'])) return null;
  const storyCreate = data['story_create'];
  const story = storyCreate['story'];
  const nestedId = isRecord(story) ? readString(story, 'id')?.trim() : undefined;
  if (nestedId) return nestedId;
  const fallbackId = readString(storyCreate, 'story_id')?.trim();
  return fallbackId || null;
}

function buildPostVariables(
  client: MobileHttpClient,
  actorId: string,
  message: string,
  privacy: MobilePostPrivacy,
  rankerRequestId: string,
  attachments: readonly MobilePhotoAttachment[],
  sessionId: string,
): Record<string, unknown> {
  const profile = client.getProfile();
  const hasMedia = attachments.length > 0;
  return {
    input: {
      reshare_original_post: 'SHARE_LINK_ONLY',
      producer_supported_features: ['LIGHTWEIGHT_REPLY'],
      place_attachment_setting: 'SHOW_ATTACHMENT',
      past_time: { time_since_original_post: 0 },
      navigation_data: {
        attribution_id_v2: `NewsFeedFragment,native_newsfeed,cold_start,${Date.now() / 1000},138990110,4748854339,,`,
      },
      message: { text: message },
      is_throwback_post: 'NOT_THROWBACK_POST',
      is_thanks_group_post: false,
      is_boost_intended: false,
      is_tags_user_selected: false,
      extensible_sprouts_ranker_request: { RequestID: rankerRequestId },
      is_welcome_to_group_post: false,
      idempotence_token: `FEED_${sessionId}`,
      tag_expansion_metadata: { tag_expansion_ids: [] },
      composer_type: 'status',
      composer_entry_picker: hasMedia ? 'media_picker' : 'NULL',
      connection_class: 'EXCELLENT',
      composer_entry_point: hasMedia ? 'media_inline_composer' : 'inline_composer',
      source: 'MOBILE',
      nectar_module: 'timeline_composer',
      composer_session_events_log: {
        number_of_copy_pastes: 0,
        number_of_keystrokes: message.length,
        composition_duration: 30,
      },
      looking_for_players: { selected_game: '' },
      is_group_linking_post: false,
      actor_id: actorId,
      client_mutation_id: randomUUID(),
      logging: { composer_session_id: sessionId },
      composer_source_surface: 'timeline',
      camera_post_context: { source: 'COMPOSER', platform: profile.platformName, deduplication_id: sessionId },
      action_timestamp: Math.floor(Date.now() / 1000),
      attachments: hasMedia ? [...attachments] : null,
      audiences: [{ undirected: { privacy: { base_state: privacy, allow: [], deny: [], tag_expansion_state: 'UNSPECIFIED' } } }],
      audiences_is_complete: true,
    },
    action_location: 'feed',
    [profile.screenVersionField]: profile.screenVersion,
    include_image_ranges: true,
    default_image_scale: '3',
    media_type: 'image/jpeg',
    nt_context: { styles_id: profile.stylesId, using_white_navbar: true, pixel_ratio: 3, is_push_on: true, [profile.screenVersionField]: profile.screenVersion },
    size_style: 'contain-fit',
  };
}

/**
 * Publishes a personal timeline post (`retryPolicy: 'never'`, uncompressed), optionally uploading
 * local photo files via `readSafeMediaFile` and running identity-verified cleanup after confirmation.
 */
export async function createPersonalPost(
  client: MobileHttpClient,
  input: MobileCreatePostInput,
): Promise<MobileCreatePostResult> {
  const actorId = input.actorId.trim();
  if (!POSITIVE_DECIMAL_UID.test(actorId)) return { state: 'rejected', error: 'Invalid actorId' };
  const privacy = input.privacy ?? 'EVERYONE';
  if (!ALLOWED_PRIVACY.has(privacy)) return { state: 'rejected', error: 'Unsupported privacy level' };
  const guard = client.captureSessionGuard();
  if (!guard()) return { state: 'rejected', error: 'Mobile session stopped' };

  const rankerRequestId = input.rankerRequestId?.trim() || (await getRankerRequestId(client, input.registry));
  if (!rankerRequestId || !guard()) {
    return { state: 'rejected', error: 'Unable to retrieve ranker_request_id' };
  }

  const combinedAttachments: MobilePhotoAttachment[] = [...(input.attachments ?? [])];
  let uploadedIdentities: readonly MobileFileIdentity[] = [];
  const mediaPaths = (input.mediaPaths ?? []).filter((entry) => entry.trim().length > 0);
  if (mediaPaths.length > 0) {
    const batch = await uploadPhotoBatch(client, mediaPaths, {
      ...(input.maxMediaBytes !== undefined ? { maxBytes: input.maxMediaBytes } : {}),
    });
    if (!batch.success) return { state: 'rejected', error: batch.error ?? 'Media upload failed' };
    combinedAttachments.push(...batch.attachments);
    uploadedIdentities = batch.fileIdentities;
  }
  if (!guard()) return { state: 'rejected', error: 'Mobile session stopped before dispatch' };

  const sessionId = input.composerSessionId ?? randomUUID();
  const op = resolveMobileOperation('mobile.createPost', input.registry);
  try {
    const frames = await client.graphqlCall({
      ...op,
      noGzip: true,
      retryPolicy: 'never',
      clientTraceId: randomUUID(),
      analyticsTags: ['nav_attribution_id={}', `session_id=UFS-${sessionId}-fg-13`, 'GraphServices'],
      variables: buildPostVariables(client, actorId, input.message, privacy, rankerRequestId, combinedAttachments, sessionId),
    });
    const first = frames[0];
    if (first === undefined) return { state: 'unknown', reason: 'unrecognized_response' };
    const errClass = classifyMobileErrors(first);
    if (errClass === 'rejected') return { state: 'rejected', error: 'Post creation rejected', response: first };
    if (!guard()) {
      return { state: 'unknown', reason: client.isSignalAborted() ? 'aborted_after_dispatch' : 'session_changed', response: first };
    }
    const storyId = errClass === 'none' ? extractStoryId(first) : null;
    if (storyId === null) return { state: 'unknown', reason: 'unrecognized_response', response: first };
    const cleanup =
      input.removeMediaAfterSuccess === true && uploadedIdentities.length > 0
        ? await cleanupVerifiedMedia(uploadedIdentities, input.pendingMediaPaths, guard)
        : undefined;
    return { state: 'confirmed', storyId, response: first, ...(cleanup !== undefined ? { cleanup } : {}) };
  } catch {
    return { state: 'unknown', reason: client.isSignalAborted() ? 'aborted_after_dispatch' : 'transport' };
  }
}
