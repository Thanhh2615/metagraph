import { MetaGraphError } from '../../core/protocol/errors.js';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  type DomainCallOptions,
  type DomainContext,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  toExecuteOptions,
} from '../_shared/context.js';
import { createClientMutationId, formatCommentMessage, spinText } from '../_shared/text.js';
import { resolveCanonicalReaction } from './reactions.js';
import {
  type MarkStorySeenInput,
  type ReactStoryInput,
  type ReplyStoryInput,
  STORY_REACTION_EMOJIS,
  type StoryActionResult,
  type UpdateStoryPrivacyInput,
} from './types.js';

function resolveActorId(ctx: DomainContext, options?: DomainCallOptions): string | undefined {
  const candidate = options?.actorId ?? options?.expectedActorId ?? ctx.session?.getActiveActorId();
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildStoryResult(
  raw: ExecutionResult<unknown>,
  clientMutationId: string,
  fallbackStoryId?: string,
): StoryActionResult {
  const directId = isRecord(raw.data) ? readString(raw.data, 'id') : undefined;
  const fallbackId = readPath(raw.raw.mergedData, [
    'direct_message_reply.story.id',
    'direct_message_thread_update_seen_state.story.id',
  ]);
  const storyId = directId ?? (typeof fallbackId === 'string' ? fallbackId : fallbackStoryId);
  return {
    ...(storyId !== undefined ? { storyId } : {}),
    clientMutationId,
    raw,
  };
}

function resolveStoryEmoji(reaction: string, random?: () => number): string {
  const trimmed = requireNonEmpty(reaction, 'reaction');
  if (!/^[a-z]+$/i.test(trimmed)) return trimmed;
  try {
    const canonical = resolveCanonicalReaction(trimmed, random);
    return STORY_REACTION_EMOJIS[canonical.type];
  } catch {
    throw new MetaGraphError({ category: 'validation', message: `Unsupported story reaction: '${reaction}'` });
  }
}

/** Sends a text reply to a story. */
export async function replyToStory(
  ctx: DomainContext,
  input: ReplyStoryInput,
  options?: DomainCallOptions,
): Promise<StoryActionResult> {
  const storyId = requireNonEmpty(input.storyId, 'storyId');
  const rawMessage = requireNonEmpty(input.message, 'message');
  const spun = input.spin !== undefined && input.spin !== false
    ? spinText(rawMessage, typeof input.spin === 'object' ? input.spin : undefined)
    : rawMessage;
  const formatted = await formatCommentMessage(spun, input.resolveMentionName);
  const text = requireNonEmpty(formatted.text, 'message');
  const clientMutationId = createClientMutationId();
  const actorId = resolveActorId(ctx, options);
  const raw = await ctx.executor.execute(
    'interactions.replyStory',
    {
      input: {
        message: text,
        story_id: storyId,
        story_reply_type: 'TEXT',
        ...(actorId !== undefined ? { actor_id: actorId } : {}),
        client_mutation_id: clientMutationId,
      },
    },
    toExecuteOptions(options),
  );
  return buildStoryResult(raw, clientMutationId, storyId);
}

/** Sends a lightweight emoji reaction to a story (`like`, `love`, `haha`, `wow`, `sorry`/`sad`, `anger`/`angry`, `support`/`care`, `random`, or direct emoji). */
export async function reactToStory(
  ctx: DomainContext,
  input: ReactStoryInput,
  options?: DomainCallOptions,
): Promise<StoryActionResult> {
  const storyId = requireNonEmpty(input.storyId, 'storyId');
  const emoji = resolveStoryEmoji(input.reaction, input.random);
  const clientMutationId = createClientMutationId();
  const actorId = resolveActorId(ctx, options);
  const raw = await ctx.executor.execute(
    'interactions.replyStory',
    {
      input: {
        lightweight_reaction_actions: { offsets: [0], reaction: emoji },
        message: emoji,
        story_id: storyId,
        story_reply_type: 'LIGHT_WEIGHT',
        ...(actorId !== undefined ? { actor_id: actorId } : {}),
        client_mutation_id: clientMutationId,
      },
    },
    toExecuteOptions(options),
  );
  return buildStoryResult(raw, clientMutationId, storyId);
}

/** Marks a story card as seen inside a story bucket. */
export async function markStorySeen(
  ctx: DomainContext,
  input: MarkStorySeenInput,
  options?: DomainCallOptions,
): Promise<StoryActionResult> {
  const bucketId = requireNonEmpty(input.bucketId, 'bucketId');
  const storyId = requireNonEmpty(input.storyId, 'storyId');
  const clientMutationId = createClientMutationId();
  const actorId = resolveActorId(ctx, options);
  const raw = await ctx.executor.execute(
    'interactions.seenStory',
    {
      scale: 1,
      input: {
        bucket_id: bucketId,
        story_id: storyId,
        ...(actorId !== undefined ? { actor_id: actorId } : {}),
        client_mutation_id: clientMutationId,
      },
    },
    toExecuteOptions(options),
  );
  return buildStoryResult(raw, clientMutationId, storyId);
}

/** Updates story audience privacy mode and optional custom participant allowlist. */
export async function updateStoryPrivacy(
  ctx: DomainContext,
  input: UpdateStoryPrivacyInput,
  options?: DomainCallOptions,
): Promise<StoryActionResult> {
  const audienceMode = requireNonEmpty(input.audienceMode, 'audienceMode');
  const participants = input.customParticipantIds !== undefined && input.customParticipantIds.length > 0
    ? input.customParticipantIds.map((id) => requirePositiveId(id, 'customParticipantIds'))
    : undefined;
  const clientMutationId = createClientMutationId();
  const actorId = resolveActorId(ctx, options);
  const executeOptions = toExecuteOptions(options);
  const raw = await ctx.executor.execute(
    'interactions.changeStoryPrivacy',
    {
      input: {
        audience_mode: audienceMode,
        ...(actorId !== undefined ? { actor_id: actorId } : {}),
        client_mutation_id: clientMutationId,
      },
    },
    executeOptions,
  );
  if (participants !== undefined) {
    const participantMutationId = createClientMutationId();
    const customRes = await ctx.executor.execute(
      'interactions.setStoryCustomParticipants',
      {
        input: {
          custom_participants: participants,
          ...(actorId !== undefined ? { actor_id: actorId } : {}),
          client_mutation_id: participantMutationId,
        },
      },
      executeOptions,
    );
    return buildStoryResult(customRes, participantMutationId);
  }
  return buildStoryResult(raw, clientMutationId);
}
