import axios, { AxiosHeaders, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import FormData from 'form-data';
import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import {
  DEFAULT_HTML_TOKEN_PATTERNS,
  DEFAULT_TOKEN_PATTERNS,
} from '../../src/core/protocol/default-patterns.js';
import { DEFAULT_WIRE_PROFILE, mergeWireProfile } from '../../src/core/protocol/wire-profile.js';
import type {
  CaptchaChallenge,
  CaptchaSolver,
  PageDriver,
  PhoneVerifier,
} from '../../src/core/transport/contracts.js';
import {
  buildGraphFormBody,
  HttpTransport,
} from '../../src/core/transport/http-transport.js';

function createMockClient(adapterImpl: AxiosAdapter) {
  const adapter = vi.fn<AxiosAdapter>(adapterImpl);
  const client = axios.create({ adapter });
  return { adapter, client };
}

function makeAxiosError(message: string, code: string, config: InternalAxiosRequestConfig): Error {
  return Object.assign(new Error(message), { code, config, isAxiosError: true });
}

describe('default-patterns and extended WireProfile', () => {
  it('exports html and token patterns with matching defaults', () => {
    expect(DEFAULT_HTML_TOKEN_PATTERNS.csrf.length).toBeGreaterThan(0);

    const bizMatch = DEFAULT_TOKEN_PATTERNS.businessAccessToken.exec(
      '{"apiAccessToken":"TOKEN_BIZ_123456"}',
    );
    expect(bizMatch?.[1]).toBe('TOKEN_BIZ_123456');

    const sampleAdsToken = 'TOK_ADS1234567890abcdefghij';
    const adsMatches = `prefix ${sampleAdsToken} suffix`.match(DEFAULT_TOKEN_PATTERNS.adsToken);
    expect(adsMatches).toEqual([sampleAdsToken]);
  });

  it('includes extended origins, paths, formKeys, and shallow-merges tokenPatterns', () => {
    expect(DEFAULT_WIRE_PROFILE.origins.altGraph).toBe('https://alt-graph.example.invalid');
    expect(DEFAULT_WIRE_PROFILE.origins.graphVideo).toBe('https://graph-video.example.invalid');
    expect(DEFAULT_WIRE_PROFILE.origins.e2eeRegister).toBe('https://reg-e2ee.example.invalid');
    expect(DEFAULT_WIRE_PROFILE.origins.mobileWeb).toBe('https://m.example.invalid');

    expect(DEFAULT_WIRE_PROFILE.paths.videoUploadStart).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.videoUploadReceive).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.videoUploadTransferPrefix).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.checkpointMediaUploadPrefix).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.accountNameChange).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.accountIdentify).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.businessCreate).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.pageSwitchFallback).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.liveViewHeartbeat).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.passwordReauth).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.adsLibrary).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.loginIdentify).toBeTruthy();
    expect(DEFAULT_WIRE_PROFILE.paths.recoverInitiate).toBeTruthy();

    expect(DEFAULT_WIRE_PROFILE.formKeys.videoChunkField).toBe('video_file_chunk');
    expect(DEFAULT_WIRE_PROFILE.formKeys.photoIdField).toBe('media_id');
    expect(DEFAULT_WIRE_PROFILE.formKeys.waterfallApp).toBe('client');
    expect(DEFAULT_WIRE_PROFILE.formKeys.passwordPrefix).toBe('#PWD_BROWSER');

    const customAdsRegex = /CUSTOM_ADS_[A-Z0-9]{10}/g;
    const merged = mergeWireProfile({
      origins: { altGraph: 'https://custom-alt.example.test' },
      paths: { recoverInitiate: '/custom/recover/' },
      formKeys: { passwordPrefix: '#PWD_CUSTOM' },
      tokenPatterns: { adsToken: customAdsRegex },
    });

    expect(merged.origins.altGraph).toBe('https://custom-alt.example.test');
    expect(merged.origins.graphVideo).toBe(DEFAULT_WIRE_PROFILE.origins.graphVideo);
    expect(merged.paths.recoverInitiate).toBe('/custom/recover/');
    expect(merged.paths.loginIdentify).toBe(DEFAULT_WIRE_PROFILE.paths.loginIdentify);
    expect(merged.formKeys.passwordPrefix).toBe('#PWD_CUSTOM');
    expect(merged.formKeys.videoChunkField).toBe('video_file_chunk');
    expect(merged.tokenPatterns.adsToken).toBe(customAdsRegex);
    expect(merged.tokenPatterns.businessAccessToken).toBe(DEFAULT_TOKEN_PATTERNS.businessAccessToken);
    expect(DEFAULT_WIRE_PROFILE.origins.altGraph).toBe('https://alt-graph.example.invalid');
  });
});

describe('extended PageDriver, PhoneVerifier, and CaptchaSolver contracts', () => {
  it('keeps minimal PageDriver valid while supporting optional browser/verification drivers', async () => {
    const minimalDriver: PageDriver = {
      evaluate: async <T>() => undefined as T,
      cookies: async () => [],
    };
    expect(await minimalDriver.cookies()).toEqual([]);

    const fullDriver: PageDriver = {
      ...minimalDriver,
      setCookies: async () => {},
      clearCookies: async () => {},
      reload: async () => {},
      click: async () => {},
      fill: async () => {},
      press: async () => {},
      isVisible: async () => true,
    };
    expect(await fullDriver.isVisible?.('#submit')).toBe(true);

    const phoneVerifier: PhoneVerifier = {
      requestNumber: async () => ({ requestId: 'req-1', phoneNumber: '+15550100', countryCode: 'US' }),
      waitForCode: async () => '123456',
      release: async () => {},
    };
    const alloc = await phoneVerifier.requestNumber({ countryCode: 'US' });
    expect(await phoneVerifier.waitForCode({ requestId: alloc.requestId })).toBe('123456');

    const solver: CaptchaSolver = {
      solve: async (challenge: CaptchaChallenge) => (challenge.type === 'image' ? 'SOLVED' : null),
    };
    expect(await solver.solve({ type: 'image', imageBytes: new Uint8Array([1, 2, 3]) })).toBe('SOLVED');
  });
});

describe('HttpTransport.requestRaw and buildGraphFormBody compatibility', () => {
  it('keeps buildGraphFormBody exported from http-transport', () => {
    expect(typeof buildGraphFormBody).toBe('function');
  });

  it('dispatches GET, POST, DELETE, and HEAD with headers, params, body, and responseType handling', async () => {
    const seen: InternalAxiosRequestConfig[] = [];
    const { client } = createMockClient(async (config) => {
      seen.push(config);
      if (config.responseType === 'arraybuffer') {
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders({ 'Content-Type': 'application/octet-stream' }),
          data: Buffer.from([1, 2, 3, 4]),
          config,
          request: { res: { responseUrl: 'https://cdn.example.test/final.bin' } },
        };
      }
      if (config.responseType === 'json') {
        return {
          status: 201,
          statusText: 'Created',
          headers: new AxiosHeaders({ 'X-Req-Id': 'req-json' }),
          data: JSON.stringify({ id: 'obj-1', ok: true }),
          config,
        };
      }
      return {
        status: config.method === 'head' ? 204 : 302,
        statusText: 'OK',
        headers: new AxiosHeaders({ Location: 'https://web.example.test/target/42' }),
        data: config.method === 'head' ? '' : 'ok-text',
        config,
      };
    });

    const transport = new HttpTransport({ axiosInstance: client });

    const getRes = await transport.requestRaw({
      method: 'GET',
      url: 'https://web.example.test/items',
      params: { q: 'hello', page: 2, omitted: undefined },
      headers: { Authorization: 'Bearer tok-1' },
      maxRedirects: 0,
      responseType: 'text',
    });
    expect(getRes.status).toBe(302);
    expect(getRes.headers?.['location']).toBe('https://web.example.test/target/42');
    expect(getRes.body).toBe('ok-text');
    expect(seen[0]?.maxRedirects).toBe(0);
    expect(seen[0]?.params).toEqual({ q: 'hello', page: 2 });

    const postRes = await transport.requestRaw({
      method: 'POST',
      url: 'https://graph.example.test/v24.0/123/feed',
      body: { message: 'hello' },
      responseType: 'json',
    });
    expect(postRes.status).toBe(201);
    expect(postRes.headers?.['x-req-id']).toBe('req-json');
    expect(postRes.body).toEqual({ id: 'obj-1', ok: true });

    const binRes = await transport.requestRaw({
      method: 'DELETE',
      url: 'https://graph.example.test/v24.0/123',
      responseType: 'arraybuffer',
    });
    expect(binRes.finalUrl).toBe('https://cdn.example.test/final.bin');
    expect(Buffer.isBuffer(binRes.body)).toBe(true);

    const headRes = await transport.requestRaw({
      method: 'HEAD',
      url: 'https://web.example.test/ping',
    });
    expect(headRes.status).toBe(204);
    expect(seen[3]?.method?.toLowerCase()).toBe('head');

    const form = new FormData();
    form.append('file', Buffer.from('abc'), { filename: 'test.txt', contentType: 'text/plain' });
    await transport.requestRaw({
      method: 'POST',
      url: 'https://upload.example.test/media',
      body: form,
    });
    const uploadCt = seen[4]?.headers instanceof AxiosHeaders ? seen[4].headers.get('content-type') : undefined;
    expect(String(uploadCt)).toContain('multipart/form-data; boundary=');
  });

  it('retries transient failures on GET/HEAD only when retryTransient is true, and never retries POST/DELETE', async () => {
    let getAttempts = 0;
    const getMock = createMockClient(async (config) => {
      getAttempts += 1;
      if (getAttempts === 1) throw makeAxiosError('reset', 'ECONNRESET', config);
      if (getAttempts === 2) {
        return { status: 503, statusText: 'Unavailable', headers: {}, data: 'busy', config };
      }
      return { status: 200, statusText: 'OK', headers: {}, data: 'recovered', config };
    });

    const getTransport = new HttpTransport({
      axiosInstance: getMock.client,
      maxRetries: 2,
      baseRetryDelayMs: 0,
    });
    const recovered = await getTransport.requestRaw({
      method: 'GET',
      url: 'https://web.example.test/data',
      retryTransient: true,
    });
    expect(recovered.status).toBe(200);
    expect(recovered.body).toBe('recovered');
    expect(getMock.adapter).toHaveBeenCalledTimes(3);

    let headAttempts = 0;
    const headMock = createMockClient(async (config) => {
      headAttempts += 1;
      if (headAttempts === 1) {
        return { status: 502, statusText: 'Bad Gateway', headers: {}, data: '', config };
      }
      return { status: 200, statusText: 'OK', headers: {}, data: '', config };
    });
    const headTransport = new HttpTransport({
      axiosInstance: headMock.client,
      maxRetries: 2,
      baseRetryDelayMs: 0,
    });
    const headRes = await headTransport.requestRaw({
      method: 'HEAD',
      url: 'https://web.example.test/head',
      retryTransient: true,
    });
    expect(headRes.status).toBe(200);
    expect(headMock.adapter).toHaveBeenCalledTimes(2);

    const noRetryMock = createMockClient(async (config) => {
      throw makeAxiosError('reset', 'ECONNRESET', config);
    });
    const noRetryTransport = new HttpTransport({
      axiosInstance: noRetryMock.client,
      maxRetries: 3,
      baseRetryDelayMs: 0,
    });

    await expect(
      noRetryTransport.requestRaw({
        method: 'GET',
        url: 'https://web.example.test/no-retry',
        retryTransient: false,
      }),
    ).rejects.toBeInstanceOf(MetaGraphError);
    expect(noRetryMock.adapter).toHaveBeenCalledTimes(1);

    await expect(
      noRetryTransport.requestRaw({
        method: 'POST',
        url: 'https://web.example.test/mutate',
        body: 'a=1',
        retryTransient: true,
      }),
    ).rejects.toBeInstanceOf(MetaGraphError);
    expect(noRetryMock.adapter).toHaveBeenCalledTimes(2);

    await expect(
      noRetryTransport.requestRaw({
        method: 'DELETE',
        url: 'https://web.example.test/mutate/1',
        retryTransient: true,
      }),
    ).rejects.toBeInstanceOf(MetaGraphError);
    expect(noRetryMock.adapter).toHaveBeenCalledTimes(3);
  });

  it('throws MetaGraphError(aborted) when AbortSignal is already aborted', async () => {
    const { adapter, client } = createMockClient(async (config) => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: 'ok',
      config,
    }));
    const transport = new HttpTransport({ axiosInstance: client });
    const ac = new AbortController();
    ac.abort();

    let caught: unknown;
    try {
      await transport.requestRaw({
        method: 'GET',
        url: 'https://web.example.test/abort',
        signal: ac.signal,
      });
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MetaGraphError);
    if (caught instanceof MetaGraphError) {
      expect(caught.category).toBe('aborted');
    }
    expect(adapter).not.toHaveBeenCalled();
  });
});
