import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import {
  listReactions,
  reactToComment,
  reactToPost,
  reactToReel,
} from './reactions.js';
import {
  listReshares,
  scrapeShareLink,
  shareToGroup,
  shareToStory,
  shareToWall,
} from './shares.js';
import {
  markStorySeen,
  reactToStory,
  replyToStory,
  updateStoryPrivacy,
} from './stories.js';
import type {
  ListReactionsInput,
  ListReactionsResult,
  ListResharesInput,
  ListResharesResult,
  MarkStorySeenInput,
  ReactCommentInput,
  ReactionResult,
  ReactPostInput,
  ReactReelInput,
  ReactStoryInput,
  ReplyStoryInput,
  ShareGroupInput,
  ShareResult,
  ShareStoryInput,
  ShareWallInput,
  StoryActionResult,
  UpdateStoryPrivacyInput,
} from './types.js';

export {
  listReactions,
  reactToComment,
  reactToPost,
  reactToReel,
  resolveCanonicalReaction,
} from './reactions.js';
export {
  listReshares,
  scrapeShareLink,
  shareToGroup,
  shareToStory,
  shareToWall,
} from './shares.js';
export {
  markStorySeen,
  reactToStory,
  replyToStory,
  updateStoryPrivacy,
} from './stories.js';
export { REACTION_TYPE_IDS, STORY_REACTION_EMOJIS } from './types.js';
export type {
  CanonicalReactionType,
  InteractionTargetResolver,
  ListReactionsInput,
  ListReactionsResult,
  ListResharesInput,
  ListResharesResult,
  MarkStorySeenInput,
  ReactCommentInput,
  ReactionResult,
  ReactionType,
  ReactorItem,
  ReactPostInput,
  ReactReelInput,
  ReactStoryInput,
  ReplyStoryInput,
  ReshareItem,
  ShareAudiencePrivacy,
  ShareGroupInput,
  ShareResult,
  ShareStoryInput,
  ShareTargetResolver,
  ShareWallInput,
  StoryActionResult,
  UpdateStoryPrivacyInput,
} from './types.js';

/** Bound interactions domain module interface exposed on `MetaGraphClient.domains.interactions`. */
export interface InteractionsDomain {
  reactToPost(input: ReactPostInput, options?: DomainCallOptions): Promise<ReactionResult>;
  reactToComment(input: ReactCommentInput, options?: DomainCallOptions): Promise<ReactionResult>;
  reactToReel(input: ReactReelInput, options?: DomainCallOptions): Promise<ReactionResult>;
  listReactions(input: ListReactionsInput, options?: DomainCallOptions): Promise<ListReactionsResult>;
  shareToWall(input: ShareWallInput, options?: DomainCallOptions): Promise<ShareResult>;
  shareToGroup(input: ShareGroupInput, options?: DomainCallOptions): Promise<ShareResult>;
  shareToStory(input: ShareStoryInput, options?: DomainCallOptions): Promise<ShareResult>;
  listReshares(input: ListResharesInput, options?: DomainCallOptions): Promise<ListResharesResult>;
  scrapeShareLink(linkUrl: string, options?: DomainCallOptions): Promise<string | undefined>;
  replyToStory(input: ReplyStoryInput, options?: DomainCallOptions): Promise<StoryActionResult>;
  reactToStory(input: ReactStoryInput, options?: DomainCallOptions): Promise<StoryActionResult>;
  markStorySeen(input: MarkStorySeenInput, options?: DomainCallOptions): Promise<StoryActionResult>;
  updateStoryPrivacy(input: UpdateStoryPrivacyInput, options?: DomainCallOptions): Promise<StoryActionResult>;
}

/** Creates a bound `InteractionsDomain` backed by `ctx`. */
export function createInteractionsDomain(ctx: DomainContext): InteractionsDomain {
  return {
    reactToPost: (input, options) => reactToPost(ctx, input, options),
    reactToComment: (input, options) => reactToComment(ctx, input, options),
    reactToReel: (input, options) => reactToReel(ctx, input, options),
    listReactions: (input, options) => listReactions(ctx, input, options),
    shareToWall: (input, options) => shareToWall(ctx, input, options),
    shareToGroup: (input, options) => shareToGroup(ctx, input, options),
    shareToStory: (input, options) => shareToStory(ctx, input, options),
    listReshares: (input, options) => listReshares(ctx, input, options),
    scrapeShareLink: (linkUrl, options) => scrapeShareLink(ctx, linkUrl, options),
    replyToStory: (input, options) => replyToStory(ctx, input, options),
    reactToStory: (input, options) => reactToStory(ctx, input, options),
    markStorySeen: (input, options) => markStorySeen(ctx, input, options),
    updateStoryPrivacy: (input, options) => updateStoryPrivacy(ctx, input, options),
  };
}
