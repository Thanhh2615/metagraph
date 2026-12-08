import type { DomainCallOptions, DomainContext } from '../domains/_shared/context.js';
import type { PaginateCursorResult } from '../domains/_shared/pagination.js';
import * as pagesFn from '../domains/pages/index.js';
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
} from '../domains/pages/index.js';

/** Page discovery, settings, roles, and engagement API bound directly to `DomainContext`. */
export class PageApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public scanManagedPages(callOpts?: DomainCallOptions): Promise<PageSummary[]> {
    return pagesFn.listManagedPages(this.#ctx, callOpts);
  }
  public scanSwitcherPages(input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageSummary>> {
    return pagesFn.listSwitcherPages(this.#ctx, input, callOpts);
  }
  public scanPagesByKeyword(keyword: string, input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageSummary>> {
    return pagesFn.searchPages(this.#ctx, keyword, input, callOpts);
  }
  public scanPageVideos(pageId: string, input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageVideoItem>> {
    return pagesFn.listPageVideos(this.#ctx, pageId, input, callOpts);
  }
  public scanPageAds(filter?: PageAdSearchFilter, input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageAdItem>> {
    return pagesFn.searchPageAds(this.#ctx, filter, input, callOpts);
  }
  public scanDeactivatedPages(callOpts?: DomainCallOptions): Promise<PageSummary[]> {
    return pagesFn.listDeactivatedPages(this.#ctx, callOpts);
  }
  public searchCategories(query: string, callOpts?: DomainCallOptions): Promise<PageCategoryItem[]> {
    return pagesFn.searchPageCategories(this.#ctx, query, callOpts);
  }
  public getBasicPageInfo(pageId: string, callOpts?: DomainCallOptions): Promise<PageBasicInfo> {
    return pagesFn.getPageBasicInfo(this.#ctx, pageId, callOpts);
  }
  public scanPageAbout(pageId: string, options?: PageAboutOptions, callOpts?: DomainCallOptions): Promise<unknown> {
    return pagesFn.getPageAbout(this.#ctx, pageId, options, callOpts);
  }
  public scanPageIntro(pageId: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return pagesFn.getPageTimelineIntro(this.#ctx, pageId, callOpts);
  }
  public getPageTransparency(delegatePageId: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return pagesFn.getPageTransparency(this.#ctx, delegatePageId, callOpts);
  }
  public getBusinessInsight(delegatePageId: string, event: string, tofuMetric: string, options?: PageBusinessInsightOptions, callOpts?: DomainCallOptions): Promise<unknown> {
    return pagesFn.getPageBusinessInsight(this.#ctx, delegatePageId, event, tofuMetric, options, callOpts);
  }
  public getDashboardInsights(pageId?: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return pagesFn.getPageDashboardInsights(this.#ctx, pageId, callOpts);
  }
  public createPage(input: CreatePageInput, callOpts?: DomainCallOptions): Promise<CreatePageResult> {
    return pagesFn.createPage(this.#ctx, input, callOpts);
  }
  public deletePage(input: DeletePageInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.deletePage(this.#ctx, input, callOpts);
  }
  public reactivatePage(pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.reactivatePage(this.#ctx, pageId, callOpts);
  }
  public changePageName(input: ChangePageNameInput, callOpts?: DomainCallOptions): Promise<ChangePageNameResult> {
    return pagesFn.changePageName(this.#ctx, input, callOpts);
  }
  public changePageCategory(pageId: string, categoryIds: readonly string[], callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.updatePageCategory(this.#ctx, pageId, categoryIds, callOpts);
  }
  public changePageAddress(input: PageAddressInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.updatePageAddress(this.#ctx, input, callOpts);
  }
  public changePagePhone(input: PagePhoneInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.updatePagePhone(this.#ctx, input, callOpts);
  }
  public changePageEmail(pageId: string, email: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.updatePageEmail(this.#ctx, pageId, email, callOpts);
  }
  public setRestrictedCountries(input: PageCountryRestrictionInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.updatePageCountryRestrictions(this.#ctx, input, callOpts);
  }
  public setCustomCta(input: PageCustomCtaInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.setPageCustomCta(this.#ctx, input, callOpts);
  }
  public updatePageSetting(input: PageSettingInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.updatePageSetting(this.#ctx, input, callOpts);
  }
  public removeCoverPhoto(pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.removePageCoverPhoto(this.#ctx, pageId, callOpts);
  }
  public deletePhoto(pageId: string, photoId: string, options?: { readonly isProfilePic?: boolean; readonly isCoverPhoto?: boolean }, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.deletePagePhoto(this.#ctx, pageId, photoId, options, callOpts);
  }
  public likePage(delegatePageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.likePage(this.#ctx, delegatePageId, callOpts);
  }
  public followPage(pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.followPage(this.#ctx, pageId, callOpts);
  }
  public inviteFriendsToLikePage(pageId: string, inviteeIds: readonly string[], callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.inviteFriendsToLikePage(this.#ctx, pageId, inviteeIds, callOpts);
  }
  public invitePostLikersToLikePage(pageId: string, postId: string, reactorId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.invitePostLikersToLikePage(this.#ctx, pageId, postId, reactorId, callOpts);
  }
  public switchToPage(options: SwitchToPageOptions): Promise<SwitchActorResult> {
    return pagesFn.switchToPage(this.#ctx, options);
  }
  public getAdminPermissions(pageId?: string, callOpts?: DomainCallOptions): Promise<PageAdminEntry[]> {
    return pagesFn.getAdminPermissions(this.#ctx, pageId, callOpts);
  }
  public listAdminInvites(userId?: string, callOpts?: DomainCallOptions): Promise<PageAdminInviteEntry[]> {
    return pagesFn.listAdminInvites(this.#ctx, userId, callOpts);
  }
  public inviteAdminPage(input: InvitePageAdminInput, callOpts?: DomainCallOptions): Promise<PageAdminInviteResult> {
    return pagesFn.inviteAdmin(this.#ctx, input, callOpts);
  }
  public respondAdminInvite(input: RespondPageAdminInviteInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.respondAdminInvite(this.#ctx, input, callOpts);
  }
  public removeAdminPage(input: RemovePageAdminInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return pagesFn.removeAdmin(this.#ctx, input, callOpts);
  }
}
