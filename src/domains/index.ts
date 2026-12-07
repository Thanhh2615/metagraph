import type { DomainContext } from './_shared/context.js';
import { type AccountDomain, createAccountDomain } from './account/index.js';
import { type AuthDomain, createAuthDomain } from './auth/index.js';
import { type CommentsDomain, createCommentsDomain } from './comments/index.js';
import { createInteractionsDomain, type InteractionsDomain } from './interactions/index.js';
import { createMediaDomain, type MediaDomain } from './media/index.js';
import { createPostsDomain, type PostsDomain } from './posts/index.js';

export * from './_shared/context.js';
export * from './_shared/pagination.js';
export * from './_shared/feedback.js';
export * from './_shared/text.js';

export * as auth from './auth/index.js';
export * as account from './account/index.js';
export * as media from './media/index.js';
export * as posts from './posts/index.js';
export * as comments from './comments/index.js';
export * as interactions from './interactions/index.js';

export { createAuthDomain, type AuthDomain } from './auth/index.js';
export { createAccountDomain, type AccountDomain } from './account/index.js';
export { createMediaDomain, type MediaDomain } from './media/index.js';
export { createPostsDomain, type PostsDomain } from './posts/index.js';
export { createCommentsDomain, type CommentsDomain } from './comments/index.js';
export { createInteractionsDomain, type InteractionsDomain } from './interactions/index.js';

/** Bound Phase 2 domain modules exposed on `MetaGraphClient.domains`. */
export interface DomainModules {
  readonly auth: AuthDomain;
  readonly account: AccountDomain;
  readonly media: MediaDomain;
  readonly posts: PostsDomain;
  readonly comments: CommentsDomain;
  readonly interactions: InteractionsDomain;
}

/** Instantiates all bound domain modules over a shared `DomainContext`. */
export function createDomains(ctx: DomainContext): DomainModules {
  return {
    auth: createAuthDomain(ctx),
    account: createAccountDomain(ctx),
    media: createMediaDomain(ctx),
    posts: createPostsDomain(ctx),
    comments: createCommentsDomain(ctx),
    interactions: createInteractionsDomain(ctx),
  };
}
