import type { DomainModules } from '../domains/index.js';
import { AccountApi, AuthApi, SettingApi } from './auth-account.api.js';
import { BusinessApi, LivestreamApi, RecoveryApi, UtilsApi } from './business-ops.api.js';
import { CommentApi, PostApi, UploadApi } from './content.api.js';
import { GroupApi } from './group.api.js';
import { PageApi } from './page.api.js';
import { FriendApi, ReactionApi, ShareApi, StoryApi } from './social.api.js';

/** Top-level familiar OOP API modules exposed directly on `MetaGraph` / `MetaGraphClient`. */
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

/** Instantiates all 16 familiar top-level `*Api` facades over bound `DomainModules`. */
export function createApiModules(domains: DomainModules): ApiModules {
  return {
    auth: new AuthApi(domains.auth),
    account: new AccountApi(domains.account),
    setting: new SettingApi(domains.account),
    upload: new UploadApi(domains.media),
    post: new PostApi(domains.posts),
    comment: new CommentApi(domains.comments),
    reaction: new ReactionApi(domains.interactions),
    share: new ShareApi(domains.interactions),
    story: new StoryApi(domains.interactions, domains.posts),
    group: new GroupApi(domains.groups),
    page: new PageApi(domains.pages),
    friend: new FriendApi(domains.friends),
    business: new BusinessApi(domains.business),
    recovery: new RecoveryApi(domains.recovery),
    livestream: new LivestreamApi(domains.livestream),
    utils: new UtilsApi(domains.account, domains.media, domains.interactions),
  };
}
