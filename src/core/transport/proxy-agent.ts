import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type net from 'node:net';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { MetaGraphError } from '../protocol/errors.js';
import type { ProxyConfig } from './contracts.js';

const HTTP_PROXY_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);
const SOCKS_PROXY_PROTOCOLS: ReadonlySet<string> = new Set([
  'socks:',
  'socks4:',
  'socks4a:',
  'socks5:',
  'socks5h:',
]);

/** Pair of HTTP and HTTPS Node agents with resolved TLS verification policy. */
export interface AgentPair {
  readonly httpAgent: http.Agent;
  readonly httpsAgent: https.Agent | HttpsProxyAgent<string> | SocksProxyAgent;
  readonly rejectUnauthorized: boolean;
}

const ipv4Lookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, family: 4 }, (err, address, family) => {
    callback(err, address, family);
  });
};

function parseValidatedProxyUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new MetaGraphError({ category: 'validation', message: 'Proxy URL must not be empty' });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (cause: unknown) {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid proxy URL', cause });
  }
  if (parsed.hostname.length === 0) {
    throw new MetaGraphError({ category: 'validation', message: 'Proxy URL must include a hostname' });
  }
  return parsed;
}

/** Validates proxy protocol and injects optional URL credentials cleanly via `URL`. */
export function buildProxyUrl(proxy: ProxyConfig): string {
  const parsed = parseValidatedProxyUrl(proxy.url);
  const supported =
    HTTP_PROXY_PROTOCOLS.has(parsed.protocol) || SOCKS_PROXY_PROTOCOLS.has(parsed.protocol);
  if (!supported) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Unsupported proxy protocol '${parsed.protocol}'`,
    });
  }
  if (proxy.username !== undefined) parsed.username = proxy.username;
  if (proxy.password !== undefined) parsed.password = proxy.password;
  return parsed.toString();
}

function createHttpProxyAgent(
  proxyUrl: URL,
  rejectUnauthorized: boolean,
  forceIpv4: boolean,
): HttpsProxyAgent<string> {
  return new HttpsProxyAgent<'https://'>(proxyUrl, {
    keepAlive: false,
    rejectUnauthorized,
    ...(forceIpv4 ? { lookup: ipv4Lookup } : {}),
  });
}

function createSocksProxyAgent(proxyUrl: URL, forceIpv4: boolean): SocksProxyAgent {
  return new SocksProxyAgent(proxyUrl, {
    keepAlive: false,
    ...(forceIpv4 ? { lookup: ipv4Lookup } : {}),
  });
}

/** Builds HTTP/HTTPS agents for direct or proxied connections with strict TLS by default. */
export function createProxyAgents(proxy?: ProxyConfig): AgentPair {
  if (proxy === undefined) {
    return {
      httpAgent: new http.Agent({ keepAlive: false }),
      httpsAgent: new https.Agent({ keepAlive: false, rejectUnauthorized: true }),
      rejectUnauthorized: true,
    };
  }

  const normalizedUrl = new URL(buildProxyUrl(proxy));
  const rejectUnauthorized = proxy.insecureTls !== true;
  const forceIpv4 = proxy.forceIpv4 !== false;

  if (SOCKS_PROXY_PROTOCOLS.has(normalizedUrl.protocol)) {
    return {
      httpAgent: createSocksProxyAgent(normalizedUrl, forceIpv4),
      httpsAgent: createSocksProxyAgent(normalizedUrl, forceIpv4),
      rejectUnauthorized,
    };
  }

  return {
    httpAgent: createHttpProxyAgent(normalizedUrl, rejectUnauthorized, forceIpv4),
    httpsAgent: createHttpProxyAgent(normalizedUrl, rejectUnauthorized, forceIpv4),
    rejectUnauthorized,
  };
}
