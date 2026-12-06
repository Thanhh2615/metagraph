import { describe, expect, it } from 'vitest';
import { CookieJar, type PageCookie } from '../../src/core/session/cookie-jar.js';

describe('CookieJar', () => {
  it('parses raw cookie strings preserving equals signs inside encoded or base64 values', () => {
    const jar = CookieJar.fromInput(
      'session_secret=42%3Aabc%3D%3D; token=aGVsbG8==; session_uid=100; ; invalid',
    );

    expect(jar.isEmpty()).toBe(false);
    expect(jar.get('session_secret')).toBe('42%3Aabc%3D%3D');
    expect(jar.get('token')).toBe('aGVsbG8==');
    expect(jar.get('session_uid')).toBe('100');
    expect(jar.get('invalid')).toBeUndefined();
  });

  it('handles empty inputs, set, delete, and deterministic serialization', () => {
    const empty = CookieJar.fromInput();
    expect(empty.isEmpty()).toBe(true);
    expect(empty.toHeaderString()).toBe('');
    expect(empty.toArray()).toEqual([]);

    const jarA = CookieJar.fromInput('z_key=1; a_key=2');
    const jarB = new CookieJar();
    jarB.set('a_key', '2');
    jarB.set('z_key', '1');

    expect(jarA.toHeaderString()).toBe('a_key=2; z_key=1');
    expect(jarB.toHeaderString()).toBe(jarA.toHeaderString());
    expect(jarA.delete('z_key')).toBe(true);
    expect(jarA.delete('missing')).toBe(false);
    expect(jarA.toHeaderString()).toBe('a_key=2');
  });

  it('merges PageCookie arrays, skips expired cookies, and keeps session cookies', () => {
    const nowMs = 1_700_000_000_000;
    const initial: PageCookie[] = [
      { name: 'session_uid', value: '100', domain: '.example.test', path: '/', expires: -1 },
      { name: 'old_cookie', value: 'keep', expires: 0 },
    ];
    const jar = CookieJar.fromInput(initial);

    jar.mergeCookies(
      [
        { name: 'old_cookie', value: 'expired', expires: 1_600_000_000 },
        { name: 'fresh', value: 'yes==', expires: 1_800_000_000 },
        { name: 'session_only', value: 'abc', expires: -1 },
      ],
      nowMs,
    );

    expect(jar.get('old_cookie')).toBeUndefined();
    expect(jar.get('fresh')).toBe('yes==');
    expect(jar.get('session_only')).toBe('abc');
    expect(jar.get('session_uid')).toBe('100');

    const snapshot = jar.toArray();
    expect(snapshot.map((entry) => entry.name)).toEqual(['fresh', 'session_only', 'session_uid']);
  });

  it('merges Set-Cookie headers ignoring attributes and removing on empty value or Max-Age=0', () => {
    const jar = CookieJar.fromInput('session_uid=100; session_secret=initial; device_token=keep');

    jar.mergeSetCookieHeaders([
      'session_secret=newVal==; Path=/; HttpOnly; Secure; SameSite=None',
      'actor_uid=200; Path=/; Domain=.example.test; Secure',
      'device_token=; Path=/; HttpOnly',
      'session_uid=100; Path=/; Max-Age=0',
    ]);

    expect(jar.get('session_secret')).toBe('newVal==');
    expect(jar.get('actor_uid')).toBe('200');
    expect(jar.get('device_token')).toBeUndefined();
    expect(jar.get('session_uid')).toBeUndefined();
    expect(jar.toHeaderString()).toBe('actor_uid=200; session_secret=newVal==');
  });

  it('does not delete valid cookies on empty Max-Age= attribute', () => {
    const jar = CookieJar.fromInput('session_uid=100');
    jar.mergeSetCookieHeaders(['sid=keep_me; Path=/; Max-Age=']);
    expect(jar.get('sid')).toBe('keep_me');
    jar.mergeSetCookieHeaders(['sid=still_keep; Path=/; Max-Age=""']);
    expect(jar.get('sid')).toBe('still_keep');
  });
});
