import { describe, expect, it, vi } from 'vitest';
import {
  createMetaGraph,
  DEFAULT_WIRE_PROFILE,
  mergeWireProfile,
  type CaptchaSolver,
  type PageCookie,
  type PageDriver,
  type PhoneVerifier,
} from '../../src/index.js';

describe('Phase 2 Gate 1 integration via createMetaGraph', () => {
  it('loads all bundled Phase 2 operations, exposes httpTransport and bound domains, and wires drivers', async () => {
    const page: PageDriver = {
      evaluate: async <T>() => ({} as T),
      cookies: async () => [
        { name: DEFAULT_WIRE_PROFILE.cookies.userId, value: '10001' },
      ],
    };
    const phoneVerifier: PhoneVerifier = {
      requestNumber: vi.fn(async () => ({ requestId: 'req-1', phoneNumber: '+15550199' })),
      waitForCode: vi.fn(async () => '654321'),
    };
    const captchaSolver: CaptchaSolver = {
      solve: vi.fn(async () => 'CAPTCHA_OK'),
    };

    const client = await createMetaGraph({
      session: {
        cookies: `${DEFAULT_WIRE_PROFILE.cookies.userId}=10001; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`,
      },
      drivers: {
        page,
        phoneVerifier,
        captchaSolver,
      },
    });

    expect(client.httpTransport).toBeDefined();
    expect(typeof client.httpTransport.requestRaw).toBe('function');

    // Backward-compatible 5 sample operations remain resolvable.
    for (const key of [
      'account.viewerProfile',
      'account.updateBio',
      'feed.listItems',
      'feed.createItem',
      'mobile.feedCreateItem',
    ]) {
      expect(client.registry.has(key)).toBe(true);
    }

    // Representative Phase 2 domain registry keys are bundled via registry/web/index.json.
    for (const key of [
      'auth.clearScrapingWarning',
      'account.updateName',
      'posts.createPersonal',
      'posts.getInfo',
      'misc.marketplaceLocation',
      'comments.list',
      'comments.create',
      'interactions.reactFeedback',
      'interactions.shareWall',
    ]) {
      expect(client.registry.has(key)).toBe(true);
    }

    expect(typeof client.domains.auth.generateTwoFactorCode).toBe('function');
    expect(typeof client.domains.account.getProfileHeader).toBe('function');
    expect(typeof client.domains.media.readSafeMediaFile).toBe('function');
    expect(typeof client.domains.posts.publishPersonalPost).toBe('function');
    expect(typeof client.domains.comments.list).toBe('function');
    expect(typeof client.domains.interactions.reactToPost).toBe('function');

    const totp = client.domains.auth.generateTwoFactorCode('JBSWY3DPEHPK3PXP', {
      timestampMs: 59_000,
    });
    expect(totp.code).toMatch(/^\d{6}$/);

    // Verify bound domain delegates through client.executor cleanly.
    const spy = vi.spyOn(client.executor, 'execute').mockResolvedValue({
      operationKey: 'account.viewerProfile',
      docId: '1000000000000001',
      transport: 'http',
      data: { id: '10001', name: 'Sample User' },
      raw: { frames: [], mergedData: {}, errors: [] },
      healed: false,
    });
    const profile = await client.domains.account.getProfileHeader('10001');
    expect(profile.name).toBe('Sample User');
    expect(spy).toHaveBeenCalledWith(
      'account.viewerProfile',
      expect.objectContaining({ userID: '10001' }),
      undefined,
    );
  });

  it('defaults custom WireProfile on bound auth cookie and session-check methods while allowing explicit overrides', async () => {
    let storedCookies: readonly PageCookie[] = [];
    const customPage: PageDriver = {
      url: () => 'https://custom.example.test/home',
      evaluate: async <T>() => true as T,
      cookies: async () => storedCookies,
      setCookies: async (cookies) => {
        storedCookies = cookies;
      },
      isVisible: async () => true,
    };

    const customClient = await createMetaGraph({
      wireProfile: {
        origins: { web: 'https://custom.example.test' },
        cookies: { userId: 'custom_uid' },
      },
      drivers: { page: customPage },
    });

    expect(customClient.domains.auth.resolveDefaultCookieDomain()).toBe('.example.test');
    const parsed = customClient.domains.auth.parseCookieString({ cookieString: 'custom_uid=42' });
    expect(parsed[0]?.domain).toBe('.example.test');

    await customClient.domains.auth.applyCookiesToPage(customPage, 'custom_uid=42');
    expect(storedCookies[0]?.domain).toBe('.example.test');
    expect(await customClient.domains.auth.isSessionAuthenticated(customPage)).toBe(true);

    const otherProfile = mergeWireProfile({ cookies: { userId: 'other_uid' } });
    expect(
      await customClient.domains.auth.isSessionAuthenticated(customPage, { profile: otherProfile }),
    ).toBe(false);
    expect(customClient.domains.auth.resolveDefaultCookieDomain(otherProfile)).toBe('.example.invalid');
  });

  it('loads all bundled Phase 3 operations and exposes bound groups/pages/friends/business/recovery/livestream domains', async () => {
    const client = await createMetaGraph({
      session: {
        cookies: `${DEFAULT_WIRE_PROFILE.cookies.userId}=10001; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`,
      },
    });

    for (const key of [
      'groups.getBasicInfo',
      'pages.listManaged',
      'friends.listAll',
      'business.getSettingsConfig',
      'recovery.navigateStep',
      'livestream.create',
    ]) {
      expect(client.registry.has(key)).toBe(true);
    }

    expect(typeof client.domains.groups.validateGroupIdentifier).toBe('function');
    expect(typeof client.domains.pages.listManaged).toBe('function');
    expect(typeof client.domains.friends.listFriends).toBe('function');
    expect(typeof client.domains.business.summarizeQuality).toBe('function');
    expect(typeof client.domains.recovery.detectFlow).toBe('function');
    expect(typeof client.domains.livestream.create).toBe('function');

    expect(client.domains.groups.validateGroupIdentifier('tech.community_01')).toBe('tech.community_01');
    const summary = client.domains.business.summarizeQuality({ status: 'ACTIVE' }, 1_700_000_000_000, '991122');
    expect(summary.businessId).toBe('991122');
    expect(summary.status).toBe('active');
    expect(client.domains.recovery.detectFlow('https://web.example.invalid/checkpoint/locked').flow).toBe('account_lock');

    const execSpy = vi.spyOn(client.executor, 'execute').mockResolvedValue({
      operationKey: 'livestream.create',
      docId: '1000000000006501',
      transport: 'http',
      data: {
        video: {
          id: 'live-1',
          input_streams: { nodes: [{ rtmp_ingest_url: 'rtmps://live.example.invalid/app/key1' }] },
        },
      },
      raw: { frames: [], mergedData: {}, errors: [] },
      healed: false,
    });
    const broadcast = await client.domains.livestream.create({ title: 'Demo live' });
    expect(broadcast.videoId).toBe('live-1');
    expect(execSpy).toHaveBeenCalledWith('livestream.create', expect.any(Object), undefined);
  });
});
