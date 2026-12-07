import { isRecord, readString } from '../core/utils/guard.js';
import type { MobileHttpClient } from './client.js';
import { resolveMobileOperation } from './profile.js';
import { classifyMobileErrors } from './screen-parser.js';
import type { MobileCurrentUser, MobileOperationLookup } from './types.js';

function extractActorRecord(frame: Record<string, unknown>): Record<string, unknown> | undefined {
  const data = frame['data'];
  if (!isRecord(data)) return undefined;
  const viewer = data['viewer'];
  if (isRecord(viewer) && isRecord(viewer['actor'])) return viewer['actor'];
  const me = data['me'];
  if (isRecord(me)) return me;
  return undefined;
}

/** Queries the currently authenticated mobile account via `mobile.getCurrentUser`. */
export async function getCurrentUser(
  client: MobileHttpClient,
  registry?: MobileOperationLookup,
): Promise<MobileCurrentUser | null> {
  const guard = client.captureSessionGuard();
  if (!guard()) return null;
  const op = resolveMobileOperation('mobile.getCurrentUser', registry);
  try {
    const frames = await client.altGraphqlCall({
      ...op,
      variables: {
        profile_pic_small_size: 120,
        profile_pic_medium_size: 280,
        profile_pic_large_size: 1080,
        is_for_chat: false,
        fetch_story_holdout: true,
      },
    });
    const first = frames[0];
    if (!guard() || first === undefined || classifyMobileErrors(first) !== 'none') {
      return null;
    }
    const actor = extractActorRecord(first);
    const id = actor !== undefined ? readString(actor, 'id')?.trim() : undefined;
    const name = actor !== undefined ? readString(actor, 'name')?.trim() : undefined;
    return {
      ...(id ? { id } : {}),
      ...(name ? { name } : {}),
      raw: first,
    };
  } catch {
    return null;
  }
}
