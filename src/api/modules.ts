import type { DomainContext } from '../domains/_shared/context.js';
import { AccountApi, AuthApi, SettingApi } from './auth-account.api.js';
import { BusinessApi, LivestreamApi, RecoveryApi, UtilsApi } from './business-ops.api.js';
import { CommentApi, PostApi, UploadApi } from './content.api.js';
import { GroupApi } from './group.api.js';
import { PageApi } from './page.api.js';
import { FriendApi, ReactionApi, ShareApi, StoryApi } from './social.api.js';

/** Top-level OOP API modules exposed directly on `MetaGraph` / `MetaGraphClient`. */
export interface ApiModules {
  readonly auth: AuthApi;
  readonly account: AccountApi;
  readonly setting: SettingApi;
  readonly upload: UploadApi;
  readonly post: PostApi;
  readonly comment: CommentApi;
  readonly reaction: ReactionApi;
  readonly share: ShareApi;
  readonly story: StoryApi;
  readonly group: GroupApi;
  readonly page: PageApi;
  readonly friend: FriendApi;
  readonly business: BusinessApi;
  readonly recovery: RecoveryApi;
  readonly livestream: LivestreamApi;
  readonly utils: UtilsApi;
}

/** Instantiates all 16 top-level `*Api` facades bound directly to a shared `DomainContext`. */
export function createApiModules(ctx: DomainContext): ApiModules {
  return {
    auth: new AuthApi(ctx),
    account: new AccountApi(ctx),
    setting: new SettingApi(ctx),
    upload: new UploadApi(ctx),
    post: new PostApi(ctx),
    comment: new CommentApi(ctx),
    reaction: new ReactionApi(ctx),
    share: new ShareApi(ctx),
    story: new StoryApi(ctx),
    group: new GroupApi(ctx),
    page: new PageApi(ctx),
    friend: new FriendApi(ctx),
    business: new BusinessApi(ctx),
    recovery: new RecoveryApi(ctx),
    livestream: new LivestreamApi(ctx),
    utils: new UtilsApi(ctx),
  };
}
