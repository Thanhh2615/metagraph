import type { DomainContext } from './_shared/context.js';
import { type AccountDomain, createAccountDomain } from './account/index.js';
import { type AuthDomain, createAuthDomain } from './auth/index.js';
import { type BusinessDomain, createBusinessDomain } from './business/index.js';
import { type CommentsDomain, createCommentsDomain } from './comments/index.js';
import { createFriendsDomain, type FriendsDomain } from './friends/index.js';
import { createGroupsDomain, type GroupsDomain } from './groups/index.js';
import { createInteractionsDomain, type InteractionsDomain } from './interactions/index.js';
import { createLivestreamDomain } from './livestream/index.js';
import { createMediaDomain, type MediaDomain } from './media/index.js';
import { createPagesDomain, type PagesDomain } from './pages/index.js';
import { createPostsDomain, type PostsDomain } from './posts/index.js';
import { createRecoveryDomain, type RecoveryDomain } from './recovery/index.js';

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
export * as groups from './groups/index.js';
export * as pages from './pages/index.js';
export * as friends from './friends/index.js';
export * as business from './business/index.js';
export * as recovery from './recovery/index.js';
export * as livestream from './livestream/index.js';

export { createAuthDomain, type AuthDomain } from './auth/index.js';
export { createAccountDomain, type AccountDomain } from './account/index.js';
export { createMediaDomain, type MediaDomain } from './media/index.js';
export { createPostsDomain, type PostsDomain } from './posts/index.js';
export { createCommentsDomain, type CommentsDomain } from './comments/index.js';
export { createInteractionsDomain, type InteractionsDomain } from './interactions/index.js';
export { createGroupsDomain, type GroupsDomain } from './groups/index.js';
export { createPagesDomain, type PagesDomain } from './pages/index.js';
export { createFriendsDomain, type FriendsDomain } from './friends/index.js';
export { createBusinessDomain, type BusinessDomain } from './business/index.js';
export { createRecoveryDomain, type RecoveryDomain } from './recovery/index.js';
export { createLivestreamDomain };

/** Bound livestream domain facade exposed on `MetaGraphClient.domains.livestream`. */
export type LivestreamDomain = ReturnType<typeof createLivestreamDomain>;

/** Bound Phase 2 & 3 domain modules exposed on `MetaGraphClient.domains`. */
export interface DomainModules {
  readonly auth: AuthDomain;
  readonly account: AccountDomain;
  readonly media: MediaDomain;
  readonly posts: PostsDomain;
  readonly comments: CommentsDomain;
  readonly interactions: InteractionsDomain;
  readonly groups: GroupsDomain;
  readonly pages: PagesDomain;
  readonly friends: FriendsDomain;
  readonly business: BusinessDomain;
  readonly recovery: RecoveryDomain;
  readonly livestream: LivestreamDomain;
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
    groups: createGroupsDomain(ctx),
    pages: createPagesDomain(ctx),
    friends: createFriendsDomain(ctx),
    business: createBusinessDomain(ctx),
    recovery: createRecoveryDomain(ctx),
    livestream: createLivestreamDomain(ctx),
  };
}
