import { randomUUID } from 'node:crypto';
import { isRecord, readString } from '../core/utils/guard.js';
import type { MobileHttpClient } from './client.js';
import { resolveMobileOperation } from './profile.js';
import { classifyMobileErrors } from './screen-parser.js';
import type { MobileFriendRequestResult, MobileOperationLookup } from './types.js';

const POSITIVE_DECIMAL_UID = /^[1-9]\d*$/;

function normalizePositiveUid(value: string): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return POSITIVE_DECIMAL_UID.test(trimmed) ? trimmed : null;
}

function normalizeResponseId(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return '';
}

function hasOutgoingRequest(frame: Record<string, unknown>, targetUid: string): boolean {
  const data = frame['data'];
  if (!isRecord(data)) return false;
  const sent = data['friend_request_send'];
  if (!isRecord(sent) || !Array.isArray(sent['friend_requestees'])) return false;
  return sent['friend_requestees'].some((entry) => {
    if (!isRecord(entry)) return false;
    return (
      normalizeResponseId(entry['id']) === targetUid &&
      readString(entry, 'friendship_status') === 'OUTGOING_REQUEST'
    );
  });
}

/**
 * Sends a mobile friend request mutation (`retryPolicy: 'never'`, uncompressed)
 * and requires an explicit `OUTGOING_REQUEST` entry matching `targetUid`.
 */
export async function sendFriendRequest(
  client: MobileHttpClient,
  actorId: string,
  targetUid: string,
  options?: { readonly clientMutationId?: string; readonly registry?: MobileOperationLookup },
): Promise<MobileFriendRequestResult> {
  const guard = client.captureSessionGuard();
  const normalizedActor = normalizePositiveUid(actorId);
  if (normalizedActor === null) {
    return { success: false, response: null, error: 'Invalid actorId' };
  }
  const normalizedTarget = normalizePositiveUid(targetUid);
  if (normalizedTarget === null || normalizedTarget === normalizedActor) {
    return { success: false, response: null, error: 'Invalid targetUid' };
  }
  if (!guard()) {
    return { success: false, response: null, error: 'Mobile session stopped' };
  }

  const op = resolveMobileOperation('mobile.sendFriendRequest', options?.registry);
  const clientMutationId = options?.clientMutationId ?? randomUUID();
  try {
    const frames = await client.graphqlCall({
      ...op,
      noGzip: true,
      retryPolicy: 'never',
      analyticsTags: ['GraphServices'],
      clientTraceId: randomUUID(),
      variables: {
        input: {
          actor_id: normalizedActor,
          friend_requestee_ids: [normalizedTarget],
          friending_channel: 'PROFILE_BUTTON',
          warn_ack_for_ids: [normalizedTarget],
          client_mutation_id: String(clientMutationId),
        },
        scale: 1,
      },
    });
    const first = frames[0];
    if (first === undefined) {
      return { success: false, response: null, error: 'Empty friend request response' };
    }
    const cleanErrors = classifyMobileErrors(first) === 'none';
    const matched = hasOutgoingRequest(first, normalizedTarget);
    const success = guard() && cleanErrors && matched;
    return {
      success,
      response: first,
      ...(success ? {} : { error: 'Friend request was not confirmed as OUTGOING_REQUEST' }),
    };
  } catch (error: unknown) {
    return {
      success: false,
      response: null,
      error: error instanceof Error ? error.message : 'Friend request failed',
    };
  }
}
