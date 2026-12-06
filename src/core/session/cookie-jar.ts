/** Browser-compatible cookie descriptor accepted and emitted by `CookieJar`. */
export interface PageCookie {
  readonly name: string;
  readonly value: string;
  readonly domain?: string;
  readonly path?: string;
  readonly expires?: number;
}

interface CookiePair {
  readonly name: string;
  readonly value: string;
}

function cloneCookie(cookie: PageCookie): PageCookie {
  return {
    name: cookie.name,
    value: cookie.value,
    ...(cookie.domain !== undefined ? { domain: cookie.domain } : {}),
    ...(cookie.path !== undefined ? { path: cookie.path } : {}),
    ...(cookie.expires !== undefined ? { expires: cookie.expires } : {}),
  };
}

function isCookieExpired(cookie: PageCookie, nowMs: number): boolean {
  if (cookie.expires === undefined || !Number.isFinite(cookie.expires) || cookie.expires <= 0) {
    return false;
  }
  return cookie.expires * 1000 <= nowMs;
}

function parseCookiePair(segment: string): CookiePair | undefined {
  const eqIndex = segment.indexOf('=');
  if (eqIndex <= 0) return undefined;
  const name = segment.slice(0, eqIndex).trim();
  if (name.length === 0) return undefined;
  const value = segment.slice(eqIndex + 1).trim();
  return { name, value };
}

function isDeleteDirective(attributes: readonly string[]): boolean {
  for (const rawAttr of attributes) {
    const eqIndex = rawAttr.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = rawAttr.slice(0, eqIndex).trim().toLowerCase();
    if (key !== 'max-age') continue;
    const rawValue = rawAttr.slice(eqIndex + 1).trim().replace(/^"|"$/g, '');
    if (rawValue.length === 0) return false;
    const parsed = Number(rawValue);
    if (Number.isFinite(parsed) && parsed <= 0) return true;
  }
  return false;
}

/** Deterministic in-memory cookie jar supporting raw headers, `PageCookie[]`, and `Set-Cookie` merges. */
export class CookieJar {
  private readonly entries = new Map<string, PageCookie>();

  /** Creates a `CookieJar` from a raw `Cookie` header string or an array of `PageCookie` entries. */
  static fromInput(input?: string | readonly PageCookie[], nowMs?: number): CookieJar {
    const jar = new CookieJar();
    if (input === undefined) return jar;
    if (typeof input === 'string') {
      jar.mergeRawHeader(input);
      return jar;
    }
    jar.mergeCookies(input, nowMs);
    return jar;
  }

  /** Returns the stored cookie value for `name`, or `undefined` if absent. */
  get(name: string): string | undefined {
    return this.entries.get(name)?.value;
  }

  /** Sets or replaces a cookie by `name` and `value`. */
  set(name: string, value: string): void {
    const trimmed = name.trim();
    if (trimmed.length === 0) return;
    this.entries.set(trimmed, { name: trimmed, value });
  }

  /** Removes a cookie by `name`, returning `true` when it existed. */
  delete(name: string): boolean {
    return this.entries.delete(name);
  }

  /** Merges `PageCookie` entries, skipping/deleting entries with past positive epoch `expires`. */
  mergeCookies(cookies: readonly PageCookie[], nowMs: number = Date.now()): void {
    for (const cookie of cookies) {
      const name = cookie.name.trim();
      if (name.length === 0) continue;
      if (isCookieExpired(cookie, nowMs)) {
        this.entries.delete(name);
        continue;
      }
      this.entries.set(name, cloneCookie({ ...cookie, name }));
    }
  }

  /** Merges HTTP `Set-Cookie` response headers while ignoring metadata attributes and honoring deletions. */
  mergeSetCookieHeaders(headers: readonly string[]): void {
    for (const header of headers) {
      this.applySetCookieHeader(header);
    }
  }

  /** Serializes cookies deterministically as `name=value; name2=value2` sorted by cookie name. */
  toHeaderString(): string {
    return this.toArray()
      .map((entry) => `${entry.name}=${entry.value}`)
      .join('; ');
  }

  /** Returns deterministic shallow copies of stored cookies sorted by name. */
  toArray(): PageCookie[] {
    return [...this.entries.values()]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((entry) => cloneCookie(entry));
  }

  /** Returns `true` when the jar currently stores zero cookies. */
  isEmpty(): boolean {
    return this.entries.size === 0;
  }

  private mergeRawHeader(rawHeader: string): void {
    for (const segment of rawHeader.split(';')) {
      const pair = parseCookiePair(segment.trim());
      if (pair === undefined) continue;
      this.entries.set(pair.name, { name: pair.name, value: pair.value });
    }
  }

  private applySetCookieHeader(header: string): void {
    const segments = header.split(';');
    const pairSegment = segments[0];
    if (pairSegment === undefined) return;
    const pair = parseCookiePair(pairSegment.trim());
    if (pair === undefined) return;
    if (pair.value.length === 0 || isDeleteDirective(segments.slice(1))) {
      this.entries.delete(pair.name);
      return;
    }
    this.set(pair.name, pair.value);
  }
}
