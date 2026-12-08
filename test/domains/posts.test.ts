import axios, { AxiosHeaders, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { mergeWireProfile } from '../../src/core/protocol/wire-profile.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import { HttpTransport } from '../../src/core/transport/http-transport.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import type { OperationSpec } from '../../src/registry/types.js';
import { validateManifestDocument, validateRegistryBundle } from '../../src/registry/validator.js';
import relayFlagsDoc from '../../registry/presets/relay-flags.json' with { type: 'json' };
import miscManifestDoc from '../../registry/web/misc.json' with { type: 'json' };
import postsManifestDoc from '../../registry/web/posts.json' with { type: 'json' };
import type { DomainContext } from '../../src/domains/_shared/context.js';
import {
  crossPostMarketplaceListing,
  publishBusinessPost,
  publishGroupPost,
  publishMarketplaceListing,
  publishPersonalPost,
  publishStory,
  resolveMarketplaceId,
  updateStoryPrivacy,
} from '../../src/domains/posts/publish.js';
import { getReelInfo, publishBusinessReel, publishReel } from '../../src/domains/posts/reels.js';
import {
  listActivityPosts,
  listFeed,
  listGroupPosts,
  listNewsFeed,
  listProfilePhotos,
  listProfilePosts,
  listProfileReels,
  listReelsFeed,
  searchMarketplace,
  searchPosts,
  searchVideos,
} from '../../src/domains/posts/feed.js';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { PostApi } from '../../src/api/content.api.js';
import {
  deleteAllActivityPosts,
  deletePosts,
  editPostDate,
  getComposerPresets,
  getGroupHighlightMentions,
  getLinkPreview,
  getMarketplaceListingInfo,
  getPostInfo,
  getPostsInfoBatch,
  markMarketplaceListingsSeen,
  searchLocationSuggestions,
  searchTagSuggestions,
  setLocale,
  setMarketplaceLocation,
  setPostsPrivacy,
} from '../../src/domains/posts/manage.js';

interface CapturedGraphCall {
  readonly friendlyName: string;
  readonly docId: string;
  readonly variables: Record<string, unknown>;
  readonly cookieHeader: string;
}

function decodeFormCall(config: InternalAxiosRequestConfig): CapturedGraphCall {
  const params = new URLSearchParams(String(config.data ?? ''));
  const rawVars = params.get('variables') ?? '{}';
  const rawCookie = config.headers?.get?.('cookie');
  return {
    friendlyName: params.get('req_friendly_name') ?? '',
    docId: params.get('doc_id') ?? '',
    variables: JSON.parse(rawVars) as Record<string, unknown>,
    cookieHeader: typeof rawCookie === 'string' ? rawCookie : '',
  };
}

async function createPostsTestContext(adapterImpl: AxiosAdapter) {
  const profile = mergeWireProfile();
  const captured: CapturedGraphCall[] = [];
  const adapter = vi.fn<AxiosAdapter>(async (config) => {
    if ((config.url ?? '').includes('/api/graphql/')) {
      captured.push(decodeFormCall(config));
    }
    return adapterImpl(config);
  });
  const client = axios.create({ adapter });
  const http = new HttpTransport({ axiosInstance: client, profile, baseRetryDelayMs: 0 });
  const session = new SessionStore({
    profile,
    cookies: [
      { name: profile.cookies.userId, value: '1000222333' },
      { name: profile.cookies.activeActorId, value: '1000222333' },
    ],
    fetcher: async () => ({
      tokens: {
        csrfToken: 'csrf-post-tok',
        lsdToken: 'lsd-post-tok',
        rev: '202',
        hsi: '888',
        hasteSession: 'hs-post',
      },
    }),
  });
  const registry = await OperationRegistry.create({
    bundled: {
      presets: relayFlagsDoc.presets,
      operations: {
        ...(postsManifestDoc.operations as Record<string, OperationSpec>),
        ...(miscManifestDoc.operations as Record<string, OperationSpec>),
      },
    },
  });
  const executor = new GraphExecutor({ registry, session, httpTransport: http, profile });
  const ctx: DomainContext = { executor, profile, session, http };
  return { ctx, captured, registry, session };
}

describe('domains/posts/publish', () => {
  it('publishes personal, group (normal & anonymous), and business posts with dynamic metadata', async () => {
    const { ctx, captured } = await createPostsTestContext(async (config) => {
      const body = String(config.data ?? '');
      if (body.includes('GroupAnonymousComposerDialogQuery')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              group: {
                inline_composer_renderer: {
                  anon_profile: { __typename: 'GroupAnonAuthorProfile', id: '900111222' },
                },
              },
            },
          }),
          config,
        };
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        data: JSON.stringify({
          data: {
            story_create: {
              story_id: '777111222',
              story: {
                id: 'story_obj_1',
                post_id: '777111222',
                feedback: { __typename: 'Feedback', id: 'feedback:777111222' },
              },
            },
          },
        }),
        config,
      };
    });

    const personal = await publishPersonalPost(ctx, {
      message: {
        text: '{Hello|Hi} @[1001] [q1]',
        spin: { index: 1 },
        convertKeycaps: true,
        resolveMentionName: async () => 'Alice',
      },
      privacy: 'ALL_FRIENDS',
    });
    expect(personal.postId).toBe('777111222');
    expect(personal.feedbackId).toBe(Buffer.from('feedback:777111222', 'utf8').toString('base64'));

    const personalVars = captured[0]?.variables['input'] as Record<string, unknown>;
    const navData = personalVars['navigation_data'] as Record<string, unknown>;
    expect(typeof navData['timestamp']).toBe('number');
    expect(Math.abs(Number(navData['timestamp']) - Date.now())).toBeLessThan(60_000);
    expect((personalVars['message'] as Record<string, unknown>)['text']).toBe('Hi Alice 1\uFE0F\u20E3');

    const groupAnon = await publishGroupPost(ctx, {
      groupId: '555444333',
      message: 'Anonymous question',
      anonymous: true,
    });
    expect(groupAnon.actorId).toBe('900111222');
    const anonCall = captured.find((c) => c.friendlyName === 'GroupAnonymousStoryCreateMutation');
    expect(anonCall).toBeDefined();
    expect(anonCall?.cookieHeader).toContain('session_uid=1000222333');

    // Whitespace anonymousActorId must trigger discovery (not fall back to real user actorId).
    const whitespaceAnon = await publishGroupPost(ctx, {
      groupId: '555444333',
      message: 'Whitespace anon id',
      anonymous: true,
      anonymousActorId: '   ',
    });
    expect(whitespaceAnon.actorId).toBe('900111222');

    // Non-anonymous post must ignore anonymousActorId and use real actor ID.
    const normalGroup = await publishGroupPost(ctx, {
      groupId: '555444333',
      message: 'Normal post',
      anonymous: false,
      anonymousActorId: '999888777',
    });
    expect(normalGroup.actorId).toBe('1000222333');

    await expect(
      publishGroupPost(ctx, {
        groupId: '555444333',
        message: 'Invalid anon id',
        anonymous: true,
        anonymousActorId: 'bad-id',
      }),
    ).rejects.toMatchObject({ category: 'validation' });

    const scheduledAt = Math.floor(Date.now() / 1000) + 3600;
    const biz = await publishBusinessPost(ctx, {
      pageId: '444333222',
      message: 'Scheduled business launch',
      videoId: '999888777',
      scheduledPublishTime: scheduledAt,
    });
    expect(biz.postId).toBe('777111222');
    expect(captured.some((c) => c.friendlyName === 'BusinessComposerScheduledVideoMutation')).toBe(true);

    const slugGroup = await publishGroupPost(ctx, { groupId: 'tech.community_01', message: 'Hi via slug' });
    expect(slugGroup.postId).toBe('777111222');
    const urlGroup = await publishGroupPost(ctx, {
      groupId: 'https://web.example.invalid/groups/555444333/',
      message: 'Hi via URL',
    });
    expect(urlGroup.postId).toBe('777111222');

    await expect(publishPersonalPost(ctx, { message: '   ' })).rejects.toMatchObject({ category: 'validation' });
    await expect(publishGroupPost(ctx, { groupId: 'invalid group!', message: 'Hi' })).rejects.toMatchObject({ category: 'validation' });
    await expect(publishGroupPost(ctx, { groupId: '   ', message: 'Hi' })).rejects.toMatchObject({ category: 'validation' });
  });

  it('publishes stories, updates story privacy, and creates/cross-posts marketplace listings', async () => {
    const { ctx, captured } = await createPostsTestContext(async (config) => {
      const body = String(config.data ?? '');
      if (body.includes('MarketplaceLeftRailNavigationContainerQuery')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { viewer: { marketplace_settings: { current_marketplace: { id: '333222111' } } } },
          }),
          config,
        };
      }
      if (body.includes('MarketplaceListingCreateMutation')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { marketplace_listing_create: { listing: { id: 'listing-1', product_item: { id: '666555444' } } } },
          }),
          config,
        };
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        data: JSON.stringify({ data: { story_create: { story: { id: 'story-999' } } } }),
        config,
      };
    });

    const story = await publishStory(ctx, { message: 'Morning update' });
    expect(story.postId).toBe('story-999');

    await updateStoryPrivacy(ctx, { audienceMode: 'CUSTOM', customParticipantIds: ['1001', '1002'] });
    expect(captured.some((c) => c.friendlyName === 'StoriesPrivacySelectorAudienceModeMutation')).toBe(true);
    expect(captured.some((c) => c.friendlyName === 'StoriesPrivacySelectorCustomParticipantsMutation')).toBe(true);

    const callsBeforeInvalid = captured.length;
    await expect(
      updateStoryPrivacy(ctx, { audienceMode: 'CUSTOM', customParticipantIds: ['1001', 'bad-id'] }),
    ).rejects.toMatchObject({ category: 'validation' });
    expect(captured).toHaveLength(callsBeforeInvalid);

    const marketId = await resolveMarketplaceId(ctx, 21.0285, 105.8542);
    expect(marketId).toBe('333222111');

    const listing = await publishMarketplaceListing(ctx, {
      kind: 'product',
      latitude: 21.0285,
      longitude: 105.8542,
      title: 'Mechanical Keyboard',
      price: 120,
      currency: 'USD',
      description: 'Clean condition',
      photoIds: ['111222'],
      condition: 'USED_GOOD',
      categoryId: '400001',
    });
    expect(listing.postId).toBe('666555444');

    await crossPostMarketplaceListing(ctx, '666555444', ['111', '222']);
    expect(captured.some((c) => c.friendlyName === 'MarketplaceItemCreateCrossPostsMutation')).toBe(true);
  });
});

describe('domains/posts/reels', () => {
  it('publishes personal/business reels and parses reel readiness info via BFS', async () => {
    const { ctx, captured } = await createPostsTestContext(async (config) => {
      const body = String(config.data ?? '');
      if (body.includes('BusinessReelComposerPublishMutation')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { cpx_reel_publish: { published_video_id: '888111222' } } }),
          config,
        };
      }
      if (body.includes('UnifiedVideoRootWithEntrypointQuery')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              video: {
                id: '888111222',
                playable_url: 'https://cdn.example.invalid/reel.mp4',
                owner: { id: '1000222333' },
                creation_story: {
                  post_id: '999000111',
                  actors: [{ id: '444555666' }],
                  feedback: { __typename: 'Feedback', id: 'feedback:999000111' },
                },
              },
            },
          }),
          config,
        };
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        data: JSON.stringify({
          data: {
            story_create: {
              story_id: '777333444',
              story: { feedback: { __typename: 'Feedback', id: 'feedback:777333444' } },
            },
          },
        }),
        config,
      };
    });

    const reel = await publishReel(ctx, {
      videoId: '888111222',
      caption: 'Short demo clip',
      affiliate: { url: 'https://shop.example.invalid/item/1', customTitle: 'Shop now' },
    });
    expect(reel.postId).toBe('777333444');
    expect(reel.videoId).toBe('888111222');

    const bizReel = await publishBusinessReel(ctx, {
      pageId: '444555666',
      videoId: '888111222',
      caption: 'Page reel launch',
      placements: ['SHORT_REEL'],
    });
    expect(bizReel.videoId).toBe('888111222');
    expect(captured.some((c) => c.friendlyName === 'BusinessReelComposerPublishMutation')).toBe(true);

    const info = await getReelInfo(ctx, '888111222', { pageId: '444555666' });
    expect(info.ready).toBe(true);
    expect(info.actorId).toBe('444555666');
    expect(info.playableUrl).toBe('https://cdn.example.invalid/reel.mp4');
    expect(info.feedbackId).toBe(Buffer.from('feedback:999000111', 'utf8').toString('base64'));

    for (const badSchedule of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        publishReel(ctx, { videoId: '888111222', caption: 'Bad schedule', scheduledPublishTime: badSchedule }),
      ).rejects.toMatchObject({ category: 'validation' });
      await expect(
        publishBusinessReel(ctx, { pageId: '444555666', videoId: '888111222', caption: 'Bad schedule', scheduledPublishTime: badSchedule }),
      ).rejects.toMatchObject({ category: 'validation' });
    }
  });
});

describe('domains/posts/feed', () => {
  it('paginates feeds with deduplication, invalid cursor reset, and dynamic search/newsfeed metadata', async () => {
    let profileCalls = 0;
    const { ctx, captured } = await createPostsTestContext(async (config) => {
      const params = new URLSearchParams(String(config.data ?? ''));
      const friendly = params.get('req_friendly_name') ?? '';
      const vars = JSON.parse(params.get('variables') ?? '{}') as Record<string, unknown>;

      if (friendly === 'ProfileTimelineFeedPaginationQuery') {
        profileCalls += 1;
        if (vars['cursor'] === 'expired_c0') {
          return {
            status: 200,
            statusText: 'OK',
            headers: new AxiosHeaders(),
            data: JSON.stringify({ errors: [{ code: 1675011, message: 'Invalid cursor' }] }),
            config,
          };
        }
        if (vars['cursor'] === undefined || vars['cursor'] === null) {
          return {
            status: 200,
            statusText: 'OK',
            headers: new AxiosHeaders(),
            data: JSON.stringify({
              data: {
                node: {
                  timeline_list_feed_units: {
                    edges: [
                      { node: { id: 'p1', post_id: '101', message: { text: 'First' }, feedback: { __typename: 'Feedback', id: 'feedback:101' } } },
                      { node: { id: 'p2', post_id: '102', message: { text: 'Second' } } },
                    ],
                    page_info: { has_next_page: true, end_cursor: 'cur_2' },
                  },
                },
              },
            }),
            config,
          };
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              node: {
                timeline_list_feed_units: {
                  edges: [
                    { node: { id: 'p2', post_id: '102', message: { text: 'Dup' } } },
                    { node: { id: 'p3', post_id: '103', message: { text: 'Third' } } },
                  ],
                  page_info: { has_next_page: false },
                },
              },
            },
          }),
          config,
        };
      }

      if (friendly === 'SearchPostsPaginatedResultsQuery' || friendly === 'SearchVideosPaginatedResultsQuery') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              serpResponse: {
                results: {
                  edges: [{ node: { id: 's1', message: { text: 'Matched' } } }],
                  page_info: { has_next_page: false },
                },
              },
            },
          }),
          config,
        };
      }

      if (friendly === 'MarketplaceSearchContentPaginationQuery') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              marketplace_search: {
                feed_units: {
                  edges: [{ node: { id: 'm1', listing: { id: 'm1', marketplace_listing_title: 'Desk' } } }],
                  page_info: { has_next_page: false },
                },
              },
            },
          }),
          config,
        };
      }

      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        data: JSON.stringify({
          data: {
            viewer: {
              news_feed: {
                stories: {
                  edges: [{ node: { id: 'nf1', post_id: '501' } }],
                  page_info: { has_next_page: false },
                },
              },
              reels_feed: { edges: [{ node: { id: 'rf1' } }], page_info: { has_next_page: false } },
              activity_log_stories: { edges: [{ node: { id: 'al1' } }], page_info: { has_next_page: false } },
            },
            node: {
              group_feed: { edges: [{ node: { id: 'gf1' } }], page_info: { has_next_page: false } },
              pageItems: { edges: [{ node: { id: 'pi1' } }], page_info: { has_next_page: false } },
            },
          },
        }),
        config,
      };
    });

    const profileRes = await listProfilePosts(ctx, '1000222333', {
      cursor: 'expired_c0',
      resetOnInvalidFirstCursor: true,
    });
    expect(profileCalls).toBe(3);
    expect(profileRes.items.map((item) => item.id)).toEqual(['101', '102', '103']);
    expect(profileRes.items[0]?.feedbackId).toBe(Buffer.from('feedback:101', 'utf8').toString('base64'));

    const searchRes = await searchPosts(ctx, 'typescript', { filters: ['recent'] });
    expect(searchRes.items).toHaveLength(1);
    const searchCall = captured.find((c) => c.friendlyName === 'SearchPostsPaginatedResultsQuery');
    const searchArgs = (searchCall?.variables['args'] as Record<string, unknown>)['context'] as Record<string, unknown>;
    expect(typeof searchArgs['bsid']).toBe('string');
    expect(Number.isFinite(Number(searchArgs['tsid']))).toBe(true);

    expect((await searchVideos(ctx, 'coding')).items).toHaveLength(1);
    expect((await listNewsFeed(ctx)).items).toHaveLength(1);
    expect((await listGroupPosts(ctx, '987654')).items).toHaveLength(1);
    expect((await listReelsFeed(ctx)).items).toHaveLength(1);
    expect((await listProfileReels(ctx, '1000222333')).items).toHaveLength(1);
    expect((await listProfilePhotos(ctx, '1000222333')).items).toHaveLength(1);
    expect((await searchMarketplace(ctx, 'desk', { latitude: 21, longitude: 105 })).items).toHaveLength(1);
    expect((await listActivityPosts(ctx)).items).toHaveLength(1);
    expect((await listFeed(ctx, 'news_feed')).items).toHaveLength(1);

    await expect(listGroupPosts(ctx, 'bad-group')).rejects.toBeInstanceOf(MetaGraphError);
  });
});

describe('domains/posts/manage and posts/index', () => {
  it('fetches post details, enforces batch size <= 50, backdates, and bulk-manages posts', async () => {
    const { ctx, captured } = await createPostsTestContext(async (config) => {
      const params = new URLSearchParams(String(config.data ?? ''));
      const friendly = params.get('req_friendly_name') ?? '';
      if (friendly === 'SinglePostDialogContentQuery') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              node: {
                post_id: '555666',
                actors: [{ id: '1000222333' }],
                message: { text: 'Detail text' },
                tracking: '{"top_level_post_id":"555666"}',
                encrypted_tracking: 'enc_tok',
                permalink_url: 'https://web.example.invalid/posts/555666',
                feedback: { __typename: 'Feedback', id: 'feedback:555666' },
              },
            },
          }),
          config,
        };
      }
      if (friendly === 'ActivityLogStoriesListPaginationQuery') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: {
              viewer: {
                activity_log_stories: {
                  edges: [{ node: { id: 'act_1' } }, { node: { id: 'act_2' } }],
                  page_info: { has_next_page: false },
                },
              },
            },
          }),
          config,
        };
      }
      if (friendly === 'ActivityLogBulkActionMutation') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({ data: { activity_log_bulk_action: { status_detail: { completed: 2 } } } }),
          config,
        };
      }
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), data: JSON.stringify({ data: { ok: true } }), config };
    });

    const detail = await getPostInfo(ctx, '555666');
    expect(detail.postId).toBe('555666');
    expect(detail.actorId).toBe('1000222333');
    expect(detail.message).toBe('Detail text');
    expect(detail.encryptedTracking).toBe('enc_tok');
    expect(detail.feedbackId).toBe(Buffer.from('feedback:555666', 'utf8').toString('base64'));

    const batch = await getPostsInfoBatch(ctx, ['555666', '555667'], { delayMs: 0 });
    expect(batch).toHaveLength(2);

    const tooMany = Array.from({ length: 51 }, (_, idx) => String(1000 + idx));
    await expect(getPostsInfoBatch(ctx, tooMany)).rejects.toMatchObject({ category: 'validation' });

    await editPostDate(ctx, { postId: '555666', year: 2026, month: 6, day: 15, hour: 10, minute: 30 });
    expect(captured.some((c) => c.friendlyName === 'StoryBackdateEditMutation')).toBe(true);

    expect(await deletePosts(ctx, ['act_1', 'act_2'])).toBe(true);
    expect(await setPostsPrivacy(ctx, ['act_1'], { base_state: 'SELF' })).toBe(true);
    expect(await deleteAllActivityPosts(ctx)).toBe(true);
  });

  it('supports marketplace info/seen/location, composer lookups, locale, and PostApi facade', async () => {
    const { ctx, captured } = await createPostsTestContext(async (config) => {
      const params = new URLSearchParams(String(config.data ?? ''));
      const friendly = params.get('req_friendly_name') ?? '';
      if (friendly === 'ComposerLocationPickerTypeaheadQuery') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { viewer: { place_typeahead: { edges: [{ node: { id: 'loc_1', name: 'Hanoi' } }] } } },
          }),
          config,
        };
      }
      if (friendly === 'ComposerTagFriendsDataSourceQuery') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { viewer: { tag_suggestions: { edges: [{ node: { id: '2001', name: 'Bob' } }] } } },
          }),
          config,
        };
      }
      if (friendly === 'GroupPostMentionsNullstateQuery') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          data: JSON.stringify({
            data: { group_typeahead_search: [{ id: '3001', name: 'Everyone' }] },
          }),
          config,
        };
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        data: JSON.stringify({
          data: {
            marketplace_listing: { id: 'item_9', marketplace_listing_title: 'Camera' },
            marketplace_listing_seen: { seen: true },
            link_preview: { title: 'Docs' },
          },
        }),
        config,
      };
    });

    const listing = await getMarketplaceListingInfo(ctx, 'item_9');
    expect(listing).toMatchObject({ id: 'item_9' });

    const seen = await markMarketplaceListingsSeen(ctx, ['item_9']);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.seen).toBe(true);

    const beforeSeenInvalid = captured.length;
    await expect(markMarketplaceListingsSeen(ctx, ['item_9', '   '])).rejects.toMatchObject({ category: 'validation' });
    expect(captured).toHaveLength(beforeSeenInvalid);

    await setMarketplaceLocation(ctx, 21.0285, 105.8542);
    expect(captured.some((c) => c.friendlyName === 'MarketplaceSetBuyLocationMutation')).toBe(true);

    const locs = await searchLocationSuggestions(ctx, 'Hanoi');
    expect(locs[0]?.id).toBe('loc_1');
    const tags = await searchTagSuggestions(ctx, 'Bob', '1000222333');
    expect(tags[0]?.id).toBe('2001');
    const mentions = await getGroupHighlightMentions(ctx, '555666', '777888');
    expect(mentions[0]?.id).toBe('3001');

    await getComposerPresets(ctx);
    await getLinkPreview(ctx, 'https://docs.example.invalid');
    await setLocale(ctx, 'en_US');

    const facade = new PostApi(ctx);
    expect(typeof facade.postToPersonal).toBe('function');
    expect(typeof facade.postReel).toBe('function');
    expect(typeof facade.scanFeed).toBe('function');
    expect(typeof facade.getPostInfo).toBe('function');
  });
});

describe('registry/web posts & misc manifest validation', () => {
  it('validates posts.json and misc.json with zero errors and zero warnings', () => {
    const knownPresets = new Set(Object.keys(relayFlagsDoc.presets));
    const postsManifest = validateManifestDocument(postsManifestDoc, knownPresets);
    const miscManifest = validateManifestDocument(miscManifestDoc, knownPresets);
    const issues = validateRegistryBundle({
      presets: relayFlagsDoc.presets,
      operations: {
        ...postsManifest.operations,
        ...miscManifest.operations,
      },
    });
    expect(issues).toEqual([]);
  });
});
