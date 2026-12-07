import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import type { PaginateCursorResult } from '../_shared/pagination.js';
import {
  getPageAbout,
  getPageBasicInfo,
  getPageBusinessInsight,
  getPageDashboardInsights,
  getPageTimelineIntro,
  getPageTransparency,
  listDeactivatedPages,
  listManagedPages,
  listPageVideos,
  listSwitcherPages,
  searchPageAds,
  searchPageCategories,
  searchPages,
} from './list.js';
import {
  changePageName,
  createPage,
  deletePage,
  deletePagePhoto,
  followPage,
  inviteFriendsToLikePage,
  invitePostLikersToLikePage,
  likePage,
  reactivatePage,
  removePageCoverPhoto,
  setPageCustomCta,
  switchToPage,
  updatePageAddress,
  updatePageCategory,
  updatePageCountryRestrictions,
  updatePageEmail,
  updatePagePhone,
  updatePageSetting,
} from './manage.js';
import {
  getAdminPermissions,
  inviteAdmin,
  listAdminInvites,
  removeAdmin,
  respondAdminInvite,
} from './roles.js';
import type {
  ChangePageNameInput,
  ChangePageNameResult,
  CreatePageInput,
  CreatePageResult,
  DeletePageInput,
  InvitePageAdminInput,
  PageAboutOptions,
  PageAdItem,
  PageAdSearchFilter,
  PageAddressInput,
  PageAdminEntry,
  PageAdminInviteEntry,
  PageAdminInviteResult,
  PageBasicInfo,
  PageBusinessInsightOptions,
  PageCategoryItem,
  PageCountryRestrictionInput,
  PageCursorInput,
  PageCustomCtaInput,
  PageMutationResult,
  PagePhoneInput,
  PageSettingInput,
  PageSummary,
  PageVideoItem,
  RemovePageAdminInput,
  RespondPageAdminInviteInput,
  SwitchActorResult,
  SwitchToPageOptions,
} from './types.js';

export * from './list.js';
export * from './manage.js';
export * from './roles.js';
export * from './types.js';

/** Bound `pages` domain facade returned by `createPagesDomain`. */
export interface PagesDomain {
  listManaged(callOpts?: DomainCallOptions): Promise<PageSummary[]>;
  listSwitcher(input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageSummary>>;
  search(keyword: string, input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageSummary>>;
  listVideos(pageId: string, input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageVideoItem>>;
  searchAds(filter?: PageAdSearchFilter, input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageAdItem>>;
  listDeactivated(callOpts?: DomainCallOptions): Promise<PageSummary[]>;
  searchCategories(query: string, callOpts?: DomainCallOptions): Promise<PageCategoryItem[]>;
  getBasicInfo(pageId: string, callOpts?: DomainCallOptions): Promise<PageBasicInfo>;
  getAbout(pageId: string, options?: PageAboutOptions, callOpts?: DomainCallOptions): Promise<unknown>;
  getTimelineIntro(pageId: string, callOpts?: DomainCallOptions): Promise<unknown>;
  getTransparency(delegatePageId: string, callOpts?: DomainCallOptions): Promise<unknown>;
  getBusinessInsight(delegatePageId: string, event: string, tofuMetric: string, options?: PageBusinessInsightOptions, callOpts?: DomainCallOptions): Promise<unknown>;
  getDashboardInsights(pageId?: string, callOpts?: DomainCallOptions): Promise<unknown>;
  create(input: CreatePageInput, callOpts?: DomainCallOptions): Promise<CreatePageResult>;
  delete(input: DeletePageInput, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  reactivate(pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  changeName(input: ChangePageNameInput, callOpts?: DomainCallOptions): Promise<ChangePageNameResult>;
  updateCategory(pageId: string, categoryIds: readonly string[], callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  updateAddress(input: PageAddressInput, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  updatePhone(input: PagePhoneInput, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  updateEmail(pageId: string, email: string, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  updateCountryRestrictions(input: PageCountryRestrictionInput, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  setCustomCta(input: PageCustomCtaInput, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  updateSetting(input: PageSettingInput, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  removeCoverPhoto(pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  deletePhoto(pageId: string, photoId: string, options?: { readonly isProfilePic?: boolean; readonly isCoverPhoto?: boolean }, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  like(delegatePageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  follow(pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  inviteFriendsToLike(pageId: string, inviteeIds: readonly string[], callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  invitePostLikersToLike(pageId: string, postId: string, reactorId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  switchTo(options: SwitchToPageOptions): Promise<SwitchActorResult>;
  getAdminPermissions(pageId?: string, callOpts?: DomainCallOptions): Promise<PageAdminEntry[]>;
  listAdminInvites(userId?: string, callOpts?: DomainCallOptions): Promise<PageAdminInviteEntry[]>;
  inviteAdmin(input: InvitePageAdminInput, callOpts?: DomainCallOptions): Promise<PageAdminInviteResult>;
  respondAdminInvite(input: RespondPageAdminInviteInput, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
  removeAdmin(input: RemovePageAdminInput, callOpts?: DomainCallOptions): Promise<PageMutationResult>;
}

/** Creates a bound `PagesDomain` client facade sharing the supplied `DomainContext`. */
export function createPagesDomain(ctx: DomainContext): PagesDomain {
  return {
    listManaged: (callOpts) => listManagedPages(ctx, callOpts),
    listSwitcher: (input, callOpts) => listSwitcherPages(ctx, input, callOpts),
    search: (keyword, input, callOpts) => searchPages(ctx, keyword, input, callOpts),
    listVideos: (pageId, input, callOpts) => listPageVideos(ctx, pageId, input, callOpts),
    searchAds: (filter, input, callOpts) => searchPageAds(ctx, filter, input, callOpts),
    listDeactivated: (callOpts) => listDeactivatedPages(ctx, callOpts),
    searchCategories: (query, callOpts) => searchPageCategories(ctx, query, callOpts),
    getBasicInfo: (pageId, callOpts) => getPageBasicInfo(ctx, pageId, callOpts),
    getAbout: (pageId, options, callOpts) => getPageAbout(ctx, pageId, options, callOpts),
    getTimelineIntro: (pageId, callOpts) => getPageTimelineIntro(ctx, pageId, callOpts),
    getTransparency: (delegatePageId, callOpts) => getPageTransparency(ctx, delegatePageId, callOpts),
    getBusinessInsight: (delegatePageId, event, tofuMetric, options, callOpts) =>
      getPageBusinessInsight(ctx, delegatePageId, event, tofuMetric, options, callOpts),
    getDashboardInsights: (pageId, callOpts) => getPageDashboardInsights(ctx, pageId, callOpts),
    create: (input, callOpts) => createPage(ctx, input, callOpts),
    delete: (input, callOpts) => deletePage(ctx, input, callOpts),
    reactivate: (pageId, callOpts) => reactivatePage(ctx, pageId, callOpts),
    changeName: (input, callOpts) => changePageName(ctx, input, callOpts),
    updateCategory: (pageId, categoryIds, callOpts) => updatePageCategory(ctx, pageId, categoryIds, callOpts),
    updateAddress: (input, callOpts) => updatePageAddress(ctx, input, callOpts),
    updatePhone: (input, callOpts) => updatePagePhone(ctx, input, callOpts),
    updateEmail: (pageId, email, callOpts) => updatePageEmail(ctx, pageId, email, callOpts),
    updateCountryRestrictions: (input, callOpts) => updatePageCountryRestrictions(ctx, input, callOpts),
    setCustomCta: (input, callOpts) => setPageCustomCta(ctx, input, callOpts),
    updateSetting: (input, callOpts) => updatePageSetting(ctx, input, callOpts),
    removeCoverPhoto: (pageId, callOpts) => removePageCoverPhoto(ctx, pageId, callOpts),
    deletePhoto: (pageId, photoId, options, callOpts) => deletePagePhoto(ctx, pageId, photoId, options, callOpts),
    like: (delegatePageId, callOpts) => likePage(ctx, delegatePageId, callOpts),
    follow: (pageId, callOpts) => followPage(ctx, pageId, callOpts),
    inviteFriendsToLike: (pageId, inviteeIds, callOpts) => inviteFriendsToLikePage(ctx, pageId, inviteeIds, callOpts),
    invitePostLikersToLike: (pageId, postId, reactorId, callOpts) =>
      invitePostLikersToLikePage(ctx, pageId, postId, reactorId, callOpts),
    switchTo: (options) => switchToPage(ctx, options),
    getAdminPermissions: (pageId, callOpts) => getAdminPermissions(ctx, pageId, callOpts),
    listAdminInvites: (userId, callOpts) => listAdminInvites(ctx, userId, callOpts),
    inviteAdmin: (input, callOpts) => inviteAdmin(ctx, input, callOpts),
    respondAdminInvite: (input, callOpts) => respondAdminInvite(ctx, input, callOpts),
    removeAdmin: (input, callOpts) => removeAdmin(ctx, input, callOpts),
  };
}
