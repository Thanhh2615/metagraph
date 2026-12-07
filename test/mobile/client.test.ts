import { gunzipSync } from 'node:zlib';
import axios, { type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import FormData from 'form-data';
import { describe, expect, it } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { classifyMobileErrors, MobileHttpClient } from '../../src/mobile/client.js';
import { DEFAULT_MOBILE_PROFILE } from '../../src/mobile/profile.js';

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, unknown>;
  readonly data: unknown;
  readonly maxRedirects?: number;
  readonly httpsAgent?: unknown;
}

function makeResponse(
  config: InternalAxiosRequestConfig,
  status: number,
  data: unknown,
): AxiosResponse {
  return {
    data,
    status,
    statusText: String(status),
    headers: {},
    config,
  };
}

function createHarness(
  handler: (config: InternalAxiosRequestConfig, callIndex: number) => Promise<AxiosResponse>,
): { readonly client: MobileHttpClient; readonly requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const adapter: AxiosAdapter = async (config) => {
    const idx = requests.length;
    requests.push({
      method: (config.method ?? 'get').toUpperCase(),
      url: config.url ?? '',
      headers: config.headers.toJSON(true),
      data: config.data,
      ...(config.maxRedirects !== undefined ? { maxRedirects: config.maxRedirects } : {}),
      ...(config.httpsAgent !== undefined ? { httpsAgent: config.httpsAgent } : {}),
    });
    return handler(config, idx);
  };
  const instance = axios.create({ adapter });
  const client = new MobileHttpClient({ axiosInstance: instance, retryDelayMs: 0 });
  return { client, requests };
}

describe('MobileHttpClient', () => {
  it('gzip-compresses graphqlCall by default, skips gzip with noGzip, and leaves altGraphqlCall uncompressed', async () => {
    const { client, requests } = createHarness(async (config) =>
      makeResponse(config, 200, '{"data":{"ok":true}}\n{"data":{"second":2}}'),
    );
    client.setAccessToken('tok_initial');

    const frames = await client.graphqlCall({
      friendlyName: 'MobileTestOp',
      clientDocId: '2000000000001001',
      variables: { alpha: 1 },
    });
    expect(frames).toEqual([{ data: { ok: true } }, { data: { second: 2 } }]);
    const first = requests[0];
    expect(first?.headers['Content-Encoding']).toBe('gzip');
    expect(first?.headers['Host']).toBe('mobile-graph.example.invalid');
    expect(first?.headers['Authorization']).toBe('OAuth tok_initial');
    expect(first?.maxRedirects).toBe(0);
    expect(Buffer.isBuffer(first?.data)).toBe(true);
    if (!Buffer.isBuffer(first?.data)) throw new Error('Expected gzipped Buffer body');
    const decoded = gunzipSync(first.data).toString('utf8');
    const params = new URLSearchParams(decoded);
    expect(params.get(DEFAULT_MOBILE_PROFILE.formKeys.friendlyName)).toBe('MobileTestOp');
    expect(params.get('client_doc_id')).toBe('2000000000001001');
    expect(params.get('variables')).toBe('{"alpha":1}');

    await client.graphqlCall({
      friendlyName: 'MobilePlainOp',
      docId: '2000000000001004',
      noGzip: true,
    });
    expect(requests[1]?.headers['Content-Encoding']).toBeUndefined();
    expect(typeof requests[1]?.data).toBe('string');

    await client.altGraphqlCall({
      friendlyName: 'MobileAltOp',
      clientDocId: '2000000000001005',
      variables: { beta: 2 },
    });
    const third = requests[2];
    expect(third?.url).toBe('https://mobile-alt-graph.example.invalid/graphql');
    expect(third?.headers['Content-Encoding']).toBeUndefined();
    expect(third?.headers['X-Graphql-Request-Purpose']).toBe('fetch');
    expect(typeof third?.data).toBe('string');
    const altParams = new URLSearchParams(String(third?.data));
    expect(altParams.get('purpose')).toBe('fetch');
    expect(altParams.get('client_country_code')).toBe('US');
  });

  it('supports restCall, uploadCall, and postBinaryCall while rejecting unsafe URLs', async () => {
    const { client, requests } = createHarness(async (config) =>
      makeResponse(config, 200, 'for (;;);{"id":"99"}'),
    );
    client.setAccessToken('tok_upload');

    await client.restCall({
      url: 'https://mobile-alt-graph.example.invalid/custom',
      body: 'a=1',
    });
    const form = new FormData();
    form.append('field', 'value');
    const uploadRes = await client.uploadCall({
      url: 'https://mobile-graph.example.invalid/me/photos',
      formData: form,
    });
    expect(uploadRes).toEqual([{ id: '99' }]);
    expect(requests[1]?.headers['Authorization']).toBe('OAuth tok_upload');

    await client.postBinaryCall({
      url: 'https://mobile-upload.example.invalid/media_video/chunk-1',
      data: Buffer.from([1, 2, 3]),
    });
    expect(requests[2]?.headers['Content-Type']).toBe('application/octet-stream');
    expect(requests[2]?.headers['Authorization']).toBe('OAuth tok_upload');

    await expect(
      client.getCall({ url: 'http://mobile-graph.example.invalid/insecure' }),
    ).rejects.toMatchObject({ category: 'validation' });
    await expect(
      client.getCall({ url: 'https://user:pass@mobile-graph.example.invalid/creds' }),
    ).rejects.toMatchObject({ category: 'validation' });
    await expect(client.getCall({ url: 'not a url' })).rejects.toBeInstanceOf(MetaGraphError);
  });

  it('retries getCall up to 3 attempts on transient 502/503/504 and socket errors unless retryPolicy is never', async () => {
    const { client, requests } = createHarness(async (config, idx) => {
      if (idx === 0) {
        return makeResponse(config, 503, 'bad gateway');
      }
      if (idx === 1) {
        const netErr = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
        throw netErr;
      }
      return makeResponse(config, 200, { dc: 'edge1', offset: 0 });
    });

    const result = await client.getCall({
      url: 'https://mobile-upload.example.invalid/media_video/abc',
    });
    expect(result).toEqual({ dc: 'edge1', offset: 0 });
    expect(requests).toHaveLength(3);

    const noRetry = createHarness(async (config) => makeResponse(config, 502, 'down'));
    await expect(
      noRetry.client.getCall({
        url: 'https://mobile-upload.example.invalid/media_video/abc',
        retryPolicy: 'never',
      }),
    ).rejects.toBeDefined();
    expect(noRetry.requests).toHaveLength(1);
  });

  it('enforces ranked stop latch on first-party origins only and resets auth latch only on new token SHA-256 digest', async () => {
    const thirdParty = createHarness(async (config) => makeResponse(config, 429, { error: 'busy' }));
    await thirdParty.client.getCall({ url: 'https://third-party.example.invalid/status' });
    expect(thirdParty.client.getStopState()).toEqual({ stopped: false, reason: null });

    const { client, requests } = createHarness(async (config, idx) => {
      if (idx === 0) {
        return makeResponse(config, 200, { error: { code: 190, type: 'OAuthException', message: 'expired' } });
      }
      if (idx === 1) {
        return makeResponse(config, 403, { error: { message: 'forbidden' } });
      }
      return makeResponse(config, 200, { ok: true });
    });

    client.setAccessToken('tok_expired');
    const guard1 = client.captureSessionGuard();
    await client.graphqlCall({ friendlyName: 'Op1', clientDocId: '1' });
    expect(client.getStopState()).toEqual({ stopped: true, reason: 'auth' });
    expect(guard1()).toBe(false);

    await expect(client.graphqlCall({ friendlyName: 'Blocked', clientDocId: '1' })).rejects.toMatchObject({
      category: 'auth',
      details: 'ERR_MOBILE_SESSION_STOPPED',
    });
    expect(requests).toHaveLength(1);

    // Same token via null -> same token must NOT clear stop latch
    client.setAccessToken(null);
    client.setAccessToken('tok_expired');
    expect(client.getStopState()).toEqual({ stopped: true, reason: 'auth' });

    // Distinct token clears auth latch and advances epoch
    client.setAccessToken('tok_fresh');
    expect(client.getStopState()).toEqual({ stopped: false, reason: null });
    expect(guard1()).toBe(false);

    // HTTP 403 arms http_refusal, which a new token MUST NOT clear
    await client.graphqlCall({ friendlyName: 'Op2', clientDocId: '1' });
    expect(client.getStopState()).toEqual({ stopped: true, reason: 'http_refusal' });
    client.setAccessToken('tok_even_fresher');
    expect(client.getStopState()).toEqual({ stopped: true, reason: 'http_refusal' });
  });

  it('passes valid HTTP 406 MFA body on login path without arming stop latch, and latches invalid 406 elsewhere', async () => {
    const mfaBody = {
      error: {
        code: 406,
        message: 'two factor required',
        error_data: { login_first_factor: 'first_factor_xyz', uid: 123456789 },
      },
    };
    const { client } = createHarness(async (config) => makeResponse(config, 406, mfaBody));

    const mfaRes = await client.restCall({
      url: 'https://mobile-alt-graph.example.invalid/auth/login',
      body: 'email=u',
    });
    expect(mfaRes).toEqual([mfaBody]);
    expect(client.getStopState()).toEqual({ stopped: false, reason: null });

    // Same body on non-login path MUST arm http_refusal
    await client.restCall({
      url: 'https://mobile-graph.example.invalid/graphql',
      body: 'x=1',
    });
    expect(client.getStopState()).toEqual({ stopped: true, reason: 'http_refusal' });

    // Rate limit 429 arms highest rank
    const rl = createHarness(async (config) => makeResponse(config, 429, { error: { message: 'slow down' } }));
    await rl.client.graphqlCall({ friendlyName: 'Op', clientDocId: '1' });
    expect(rl.client.getStopState()).toEqual({ stopped: true, reason: 'rate_limit' });
    await expect(rl.client.graphqlCall({ friendlyName: 'Op', clientDocId: '1' })).rejects.toMatchObject({
      category: 'rate_limit',
    });

    // Invalid 406 body on login path (simultaneous access_token) MUST arm http_refusal
    const badMfa = createHarness(async (config) =>
      makeResponse(config, 406, { ...mfaBody, access_token: 'unexpected' }),
    );
    await badMfa.client.restCall({
      url: 'https://mobile-alt-graph.example.invalid/auth/login',
      body: 'email=u',
    });
    expect(badMfa.client.getStopState()).toEqual({ stopped: true, reason: 'http_refusal' });

    // Concurrent responses upgrade auth (1) -> rate_limit (3) and never downgrade back to auth (1)
    const releases: Array<() => void> = [];
    const concurrent = createHarness(
      (config, idx) =>
        new Promise<AxiosResponse>((resolvePromise) => {
          releases.push(() => {
            if (idx === 0) resolvePromise(makeResponse(config, 401, { error: { message: 'unauth' } }));
            else if (idx === 1) resolvePromise(makeResponse(config, 429, { error: { message: 'limit' } }));
            else resolvePromise(makeResponse(config, 401, { error: { message: 'unauth-late' } }));
          });
        }),
    );
    const p1 = concurrent.client.graphqlCall({ friendlyName: 'A', clientDocId: '1' });
    const p2 = concurrent.client.graphqlCall({ friendlyName: 'B', clientDocId: '1' });
    const p3 = concurrent.client.graphqlCall({ friendlyName: 'C', clientDocId: '1' });
    releases[0]?.();
    await p1;
    expect(concurrent.client.getStopState()).toEqual({ stopped: true, reason: 'auth' });
    releases[1]?.();
    await p2;
    expect(concurrent.client.getStopState()).toEqual({ stopped: true, reason: 'rate_limit' });
    releases[2]?.();
    await p3;
    expect(concurrent.client.getStopState()).toEqual({ stopped: true, reason: 'rate_limit' });
  });

  it('omits automatic Authorization header on third-party origins across all request methods while keeping explicit overrides', async () => {
    const { client, requests } = createHarness(async (config) => makeResponse(config, 200, { ok: true }));
    client.setAccessToken('secret_first_party_tok');

    await client.getCall({ url: 'https://third-party.example.invalid/asset' });
    await client.graphqlCall({
      url: 'https://third-party.example.invalid/graphql',
      friendlyName: 'ThirdPartyOp',
      clientDocId: '1',
      noGzip: true,
      customHeaders: { 'content-encoding': 'gzip' },
    });
    await client.altGraphqlCall({
      url: 'https://third-party.example.invalid/graphql',
      friendlyName: 'ThirdPartyAlt',
      clientDocId: '1',
    });
    const form = new FormData();
    form.append('k', 'v');
    await client.uploadCall({ url: 'https://third-party.example.invalid/upload', formData: form });
    await client.postBinaryCall({
      url: 'https://third-party.example.invalid/bin',
      data: Buffer.from([1]),
    });

    for (const req of requests) {
      expect(req.headers['Authorization']).toBeUndefined();
    }
    expect(requests[1]?.headers['Content-Encoding']).toBeUndefined();
    expect(requests[1]?.headers['content-encoding']).toBeUndefined();

    // Explicit customHeaders Authorization still honored when caller supplies it intentionally
    await client.getCall({
      url: 'https://third-party.example.invalid/explicit',
      customHeaders: { Authorization: 'Bearer explicit_ext' },
    });
    expect(requests[5]?.headers['Authorization']).toBe('Bearer explicit_ext');
  });

  it('honors AbortSignal cancellation and classifies inline errors strictly', async () => {
    const controller = new AbortController();
    const adapter: AxiosAdapter = async (config) => makeResponse(config, 200, { ok: true });
    const client = new MobileHttpClient({
      axiosInstance: axios.create({ adapter }),
      signal: controller.signal,
    });
    const guard = client.captureSessionGuard();
    expect(guard()).toBe(true);
    controller.abort();
    expect(guard()).toBe(false);
    expect(client.isSignalAborted()).toBe(true);
    await expect(client.graphqlCall({ friendlyName: 'Op', clientDocId: '1' })).rejects.toMatchObject({
      category: 'aborted',
    });

    expect(classifyMobileErrors({ data: {} })).toBe('none');
    expect(classifyMobileErrors({ errors: [] })).toBe('none');
    expect(classifyMobileErrors({ error: { message: 'denied' } })).toBe('rejected');
    expect(classifyMobileErrors({ errors: [{ message: 'bad var' }] })).toBe('rejected');
    expect(classifyMobileErrors({ error: { message: '   ' } })).toBe('unknown');
    expect(classifyMobileErrors({ errors: 'bad' })).toBe('unknown');
  });
});
