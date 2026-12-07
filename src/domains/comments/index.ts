import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import { listComments } from './list.js';
import type {
  CommentLivestreamInput,
  CommentWriteResult,
  CreateAnonymousCommentInput,
  CreateCommentInput,
  ListCommentsInput,
  ListCommentsResult,
  PinLivestreamCommentInput,
  PublishVideoCommentInput,
  ReplyCommentInput,
} from './types.js';
import {
  commentAnonymous,
  commentLivestream,
  createComment,
  pinLivestreamComment,
  publishVideoComment,
  replyComment,
} from './write.js';

export { listComments } from './list.js';
export {
  commentAnonymous,
  commentLivestream,
  createComment,
  pinLivestreamComment,
  publishVideoComment,
  replyComment,
} from './write.js';
export type {
  CommentAttachmentInput,
  CommentAttachmentUploader,
  CommentAuthor,
  CommentFeedbackTarget,
  CommentItem,
  CommentLivestreamInput,
  CommentWriteResult,
  CreateAnonymousCommentInput,
  CreateCommentInput,
  FeedbackTargetResolver,
  ListCommentsInput,
  ListCommentsResult,
  PinLivestreamCommentInput,
  PublishVideoCommentInput,
  ReplyCommentInput,
} from './types.js';

/** Bound comments domain module interface exposed on `MetaGraphClient.domains.comments`. */
export interface CommentsDomain {
  list(input: ListCommentsInput, options?: DomainCallOptions): Promise<ListCommentsResult>;
  create(input: CreateCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult>;
  reply(input: ReplyCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult>;
  createAnonymous(input: CreateAnonymousCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult>;
  commentLivestream(input: CommentLivestreamInput, options?: DomainCallOptions): Promise<CommentWriteResult>;
  pinLivestreamComment(input: PinLivestreamCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult>;
  publishVideoComment(input: PublishVideoCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult>;
}

/** Creates a bound `CommentsDomain` backed by `ctx`. */
export function createCommentsDomain(ctx: DomainContext): CommentsDomain {
  return {
    list: (input, options) => listComments(ctx, input, options),
    create: (input, options) => createComment(ctx, input, options),
    reply: (input, options) => replyComment(ctx, input, options),
    createAnonymous: (input, options) => commentAnonymous(ctx, input, options),
    commentLivestream: (input, options) => commentLivestream(ctx, input, options),
    pinLivestreamComment: (input, options) => pinLivestreamComment(ctx, input, options),
    publishVideoComment: (input, options) => publishVideoComment(ctx, input, options),
  };
}
