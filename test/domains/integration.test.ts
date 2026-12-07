import { describe, expect, it, vi } from 'vitest';
import {
  createMetaGraph,
  DEFAULT_WIRE_PROFILE,
  type CaptchaSolver,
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
});
