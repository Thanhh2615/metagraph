import type { DomainCallOptions } from '../domains/_shared/context.js';
import type { PaginateCursorResult } from '../domains/_shared/pagination.js';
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
  PagesDomain,
  PageSettingInput,
  PageSummary,
  PageVideoItem,
  RemovePageAdminInput,
  RespondPageAdminInviteInput,
  SwitchActorResult,
  SwitchToPageOptions,
} from '../domains/pages/index.js';

/** Familiar page discovery, settings, roles, and engagement API wrapper over `PagesDomain`. */
export class PageApi {
  readonly #pages: PagesDomain;
  public constructor(pages: PagesDomain) { this.#pages = pages; }

  public scanManagedPages(callOpts?: DomainCallOptions): Promise<PageSummary[]> {
    return this.#pages.listManaged(callOpts);
  }
  public scanSwitcherPages(input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageSummary>> {
    return this.#pages.listSwitcher(input, callOpts);
  }
  public scanPagesByKeyword(keyword: string, input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageSummary>> {
    return this.#pages.search(keyword, input, callOpts);
  }
  public scanPageVideos(pageId: string, input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageVideoItem>> {
    return this.#pages.listVideos(pageId, input, callOpts);
  }
  public scanPageAds(filter?: PageAdSearchFilter, input?: PageCursorInput, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageAdItem>> {
    return this.#pages.searchAds(filter, input, callOpts);
  }
  public scanDeactivatedPages(callOpts?: DomainCallOptions): Promise<PageSummary[]> {
    return this.#pages.listDeactivated(callOpts);
  }
  public searchCategories(query: string, callOpts?: DomainCallOptions): Promise<PageCategoryItem[]> {
    return this.#pages.searchCategories(query, callOpts);
  }
  public getBasicPageInfo(pageId: string, callOpts?: DomainCallOptions): Promise<PageBasicInfo> {
    return this.#pages.getBasicInfo(pageId, callOpts);
  }
  public scanPageAbout(pageId: string, options?: PageAboutOptions, callOpts?: DomainCallOptions): Promise<unknown> {
    return this.#pages.getAbout(pageId, options, callOpts);
  }
  public scanPageIntro(pageId: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return this.#pages.getTimelineIntro(pageId, callOpts);
  }
  public getPageTransparency(delegatePageId: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return this.#pages.getTransparency(delegatePageId, callOpts);
  }
  public getBusinessInsight(delegatePageId: string, event: string, tofuMetric: string, options?: PageBusinessInsightOptions, callOpts?: DomainCallOptions): Promise<unknown> {
    return this.#pages.getBusinessInsight(delegatePageId, event, tofuMetric, options, callOpts);
  }
  public getDashboardInsights(pageId?: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return this.#pages.getDashboardInsights(pageId, callOpts);
  }
  public createPage(input: CreatePageInput, callOpts?: DomainCallOptions): Promise<CreatePageResult> {
    return this.#pages.create(input, callOpts);
  }
  public deletePage(input: DeletePageInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.delete(input, callOpts);
  }
  public reactivatePage(pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.reactivate(pageId, callOpts);
  }
  public changePageName(input: ChangePageNameInput, callOpts?: DomainCallOptions): Promise<ChangePageNameResult> {
    return this.#pages.changeName(input, callOpts);
  }
  public changePageCategory(pageId: string, categoryIds: readonly string[], callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.updateCategory(pageId, categoryIds, callOpts);
  }
  public changePageAddress(input: PageAddressInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.updateAddress(input, callOpts);
  }
  public changePagePhone(input: PagePhoneInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.updatePhone(input, callOpts);
  }
  public changePageEmail(pageId: string, email: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.updateEmail(pageId, email, callOpts);
  }
  public setRestrictedCountries(input: PageCountryRestrictionInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.updateCountryRestrictions(input, callOpts);
  }
  public setCustomCta(input: PageCustomCtaInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.setCustomCta(input, callOpts);
  }
  public updatePageSetting(input: PageSettingInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.updateSetting(input, callOpts);
  }
  public removeCoverPhoto(pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.removeCoverPhoto(pageId, callOpts);
  }
  public deletePhoto(pageId: string, photoId: string, options?: { readonly isProfilePic?: boolean; readonly isCoverPhoto?: boolean }, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.deletePhoto(pageId, photoId, options, callOpts);
  }
  public likePage(delegatePageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.like(delegatePageId, callOpts);
  }
  public followPage(pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.follow(pageId, callOpts);
  }
  public inviteFriendsToLikePage(pageId: string, inviteeIds: readonly string[], callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.inviteFriendsToLike(pageId, inviteeIds, callOpts);
  }
  public invitePostLikersToLikePage(pageId: string, postId: string, reactorId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.invitePostLikersToLike(pageId, postId, reactorId, callOpts);
  }
  public switchToPage(options: SwitchToPageOptions): Promise<SwitchActorResult> {
    return this.#pages.switchTo(options);
  }
  public getAdminPermissions(pageId?: string, callOpts?: DomainCallOptions): Promise<PageAdminEntry[]> {
    return this.#pages.getAdminPermissions(pageId, callOpts);
  }
  public listAdminInvites(userId?: string, callOpts?: DomainCallOptions): Promise<PageAdminInviteEntry[]> {
    return this.#pages.listAdminInvites(userId, callOpts);
  }
  public inviteAdminPage(input: InvitePageAdminInput, callOpts?: DomainCallOptions): Promise<PageAdminInviteResult> {
    return this.#pages.inviteAdmin(input, callOpts);
  }
  public respondAdminInvite(input: RespondPageAdminInviteInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.respondAdminInvite(input, callOpts);
  }
  public removeAdminPage(input: RemovePageAdminInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
    return this.#pages.removeAdmin(input, callOpts);
  }
}
