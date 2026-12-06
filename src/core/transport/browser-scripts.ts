import type { WireProfile } from '../protocol/wire-profile.js';

const REQUIRE_HELPER_JS = `
  function tryRequire(name) {
    try {
      if (typeof window !== 'undefined' && typeof window.require === 'function') return window.require(name);
    } catch (_err) {}
    return undefined;
  }`;

const JAZOEST_HELPER_JS = `
  function computeJazoest(token) {
    if (!token) return '';
    var sum = 0;
    for (var i = 0; i < token.length; i += 1) sum += token.charCodeAt(i);
    return '2' + sum;
  }`;

const SAFE_KEY_HELPER_JS = `
  function isSafeKey(key) {
    return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
  }`;

const SAFE_CALL_HELPER_JS = `
  function safeCall(obj, method) {
    try {
      if (obj && typeof obj[method] === 'function') return obj[method]();
    } catch (_err) {}
    return undefined;
  }`;

const LIVE_TOKEN_READER_JS = `
  function readLiveTokens(modules, skipCsrf) {
    var out = {};
    var lsd = tryRequire(modules.lsd);
    var site = tryRequire(modules.siteData);
    if (!skipCsrf) {
      var csrfMod = tryRequire(modules.csrfToken);
      var csrfInit = tryRequire(modules.csrfInitial);
      var csrf = safeCall(csrfMod, 'getToken') || (csrfMod && csrfMod.token) || (csrfInit && csrfInit.token) || '';
      var csrfAlt = (csrfMod && csrfMod.async_get_token) || (csrfInit && csrfInit.async_get_token) || '';
      if (csrf) out.csrfToken = String(csrf);
      if (csrfAlt) out.csrfTokenAlt = String(csrfAlt);
    }
    var lsdTok = (lsd && lsd.token) || '';
    if (lsdTok) out.lsdToken = String(lsdTok);
    var seed = out.csrfToken || out.lsdToken || '';
    if (seed) out.jazoest = computeJazoest(seed);
    if (site && typeof site === 'object') {
      var rev = site.server_revision !== undefined ? site.server_revision : site.client_revision;
      if (rev !== undefined) out.rev = String(rev);
      if (site.__spin_r !== undefined) out.spinR = String(site.__spin_r);
      if (site.__spin_b !== undefined) out.spinB = String(site.__spin_b);
      if (site.__spin_t !== undefined) out.spinT = String(site.__spin_t);
      if (site.haste_session !== undefined) out.hasteSession = String(site.haste_session);
      if (site.hsi !== undefined) out.hsi = String(site.hsi);
    }
    return out;
  }`;

const DISCOVERY_EXTRACTOR_JS = `
  function readScalarProvider(provider) {
    var val = provider && typeof provider.get === 'function' ? provider.get() : provider;
    if (val === null || typeof val === 'boolean' || typeof val === 'string') return { ok: true, val: val };
    if (typeof val === 'number' && Number.isFinite(val)) return { ok: true, val: val };
    return { ok: false };
  }
  function extractDescriptor(rawMod, args, relayFlagPrefix) {
    var mod = rawMod && typeof rawMod === 'object' && !rawMod.params && rawMod.default ? rawMod.default : rawMod;
    if (!mod || typeof mod !== 'object' || !mod.params || typeof mod.params !== 'object') return null;
    var isReq = mod.kind === 'Request' && mod.operation && Array.isArray(mod.operation.argumentDefinitions);
    var isPreload = args.kind === 'query' && mod.kind === 'PreloadableConcreteRequest';
    if ((!isReq && !isPreload) || mod.params.name !== args.friendlyName || mod.params.operationKind !== args.kind) return null;
    if (typeof mod.params.id !== 'string' || !mod.params.id) return null;
    var provided = {};
    var pv = mod.params.providedVariables;
    if (pv && typeof pv === 'object') {
      var keys = Object.keys(pv);
      for (var i = 0; i < keys.length; i += 1) {
        var k = keys[i];
        if (!k || !isSafeKey(k)) continue;
        try { var parsed = readScalarProvider(pv[k]); if (parsed.ok) provided[k] = parsed.val; } catch (_e) {}
      }
    }
    var result = { found: true, docId: mod.params.id, providedVariables: provided };
    if (isReq) {
      var argNames = [];
      var defs = mod.operation.argumentDefinitions;
      for (var j = 0; j < defs.length; j += 1) {
        var d = defs[j];
        if (d && d.kind === 'LocalArgument' && typeof d.name === 'string' && d.name && !d.name.startsWith(relayFlagPrefix)) {
          argNames.push(d.name);
        }
      }
      result.argumentNames = argNames;
    }
    return result;
  }`;

/** Builds a clean, non-obfuscated browser XHR dispatch script parameterized via `[payload]`. */
export function buildXhrDispatchScript(profile: WireProfile): string {
  const cfg = JSON.stringify({
    runtimeModules: profile.runtimeModules,
    formKeys: profile.formKeys,
    headers: {
      friendlyName: profile.headers.friendlyName,
      lsd: profile.headers.lsd,
      asbdId: profile.headers.asbdId,
      asbdValue: profile.headers.asbdValue,
    },
    defaultPath: profile.paths.graphql,
  });
  return `(async function (payload) {
  var cfg = ${cfg};
  ${REQUIRE_HELPER_JS}${JAZOEST_HELPER_JS}${SAFE_KEY_HELPER_JS}${SAFE_CALL_HELPER_JS}${LIVE_TOKEN_READER_JS}
  var isAnonymous = Boolean(payload && payload.anonymous);
  var live = readLiveTokens(cfg.runtimeModules, isAnonymous);
  var fallback = (payload && payload.fallbackTokens) || {};
  var actorId = '0';
  var userId = '0';
  if (!isAnonymous) {
    var cur = tryRequire(cfg.runtimeModules.currentUser);
    var curInit = tryRequire(cfg.runtimeModules.currentUserInitial);
    var curActorId = safeCall(cur, 'getAccountID') || (curInit && curInit.ACCOUNT_ID) || '';
    var curUserId = safeCall(cur, 'getID') || (curInit && curInit.USER_ID) || '';
    var payloadActorId = fallback.actorId && fallback.actorId !== '0' ? String(fallback.actorId) : '';
    var payloadUserId = fallback.userId && fallback.userId !== '0' ? String(fallback.userId) : '';
    actorId = payloadActorId || curActorId || fallback.actorId || '0';
    userId = payloadUserId || curUserId || fallback.userId || '0';
  }
  var fk = cfg.formKeys;
  var params = new URLSearchParams();
  if (payload.docId) params.set(fk.docId, payload.docId);
  if (payload.clientDocId) params.set(fk.clientDocId, payload.clientDocId);
  params.set(fk.friendlyName, payload.friendlyName);
  params.set(fk.callerClass, payload.callerClass);
  params.set(fk.variables, JSON.stringify(payload.variables || {}));
  var csrf = isAnonymous ? '' : (live.csrfToken || fallback.csrfToken || '');
  var csrfAlt = isAnonymous ? '' : (live.csrfTokenAlt || fallback.csrfTokenAlt || '');
  var lsd = live.lsdToken || fallback.lsdToken || '';
  var jazoest = live.jazoest || fallback.jazoest || computeJazoest(csrf || lsd);
  if (csrf) params.set(fk.csrfToken, csrf);
  if (csrfAlt) params.set(fk.csrfTokenAlt, csrfAlt);
  if (lsd) params.set(fk.lsdToken, lsd);
  if (jazoest) params.set(fk.jazoest, jazoest);
  params.set(fk.actorId, String(actorId));
  params.set(fk.userId, String(userId));
  params.set(fk.asyncFlag, '1');
  params.set(fk.reqCounter, String(fallback.reqCounter || '1'));
  params.set(fk.hasteSession, live.hasteSession || fallback.hasteSession || '0');
  params.set(fk.rev, live.rev || fallback.rev || '1000000000');
  params.set(fk.spinR, live.spinR || fallback.spinR || live.rev || fallback.rev || '1000000000');
  params.set(fk.spinB, live.spinB || fallback.spinB || 'trunk');
  params.set(fk.spinT, live.spinT || fallback.spinT || String(Math.floor(Date.now() / 1000)));
  params.set(fk.dyn, fallback.dyn || '');
  params.set(fk.csr, fallback.csr || '');
  params.set(fk.hsi, live.hsi || fallback.hsi || '0');
  params.set(fk.clientReq, '15');
  params.set(fk.serverTimestamps, 'true');
  if (payload.businessId) params.set(fk.businessId, payload.businessId);
  if (Array.isArray(payload.analyticsTags) && payload.analyticsTags.length > 0) params.set(fk.analyticsTags, JSON.stringify(payload.analyticsTags));
  return new Promise(function (resolve, reject) {
    var xhr = new XMLHttpRequest();
    xhr.open('POST', payload.url || cfg.defaultPath, true);
    xhr.withCredentials = !isAnonymous;
    xhr.timeout = typeof payload.timeoutMs === 'number' && payload.timeoutMs > 0 ? payload.timeoutMs : 30000;
    xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
    xhr.setRequestHeader(cfg.headers.friendlyName, payload.friendlyName);
    xhr.setRequestHeader(cfg.headers.asbdId, cfg.headers.asbdValue);
    if (lsd) xhr.setRequestHeader(cfg.headers.lsd, lsd);
    if (payload.extraHeaders && typeof payload.extraHeaders === 'object') {
      var keys = Object.keys(payload.extraHeaders);
      for (var i = 0; i < keys.length; i += 1) {
        var hk = keys[i];
        if (hk && isSafeKey(hk)) xhr.setRequestHeader(hk, String(payload.extraHeaders[hk]));
      }
    }
    xhr.onload = function () { resolve({ status: xhr.status, body: xhr.responseText, finalUrl: xhr.responseURL || window.location.href }); };
    xhr.onerror = function () { reject(new Error('Browser XHR network error')); };
    xhr.ontimeout = function () { reject(new Error('Browser XHR request timed out')); };
    xhr.onabort = function () { reject(new Error('Browser XHR request aborted')); };
    xhr.send(params.toString());
  });
})`;
}

/** Builds a clean browser Relay network dispatch script parameterized via `[payload]`. */
export function buildRelayDispatchScript(profile: WireProfile): string {
  const cfg = JSON.stringify({ relayModule: profile.runtimeModules.relayEnvironment });
  return `(async function (payload) {
  var cfg = ${cfg};
  ${REQUIRE_HELPER_JS}
  var env = tryRequire(cfg.relayModule);
  var network = env && typeof env.getNetwork === 'function' ? env.getNetwork() : null;
  if (!network || typeof network.execute !== 'function') throw new Error('Relay environment network is unavailable');
  var reqParams = { id: payload.docId || null, name: payload.friendlyName, operationKind: payload.kind || 'query', metadata: {}, text: null };
  var timeoutMs = typeof payload.timeoutMs === 'number' && payload.timeoutMs > 0 ? payload.timeoutMs : 30000;
  var exec = network.execute(reqParams, payload.variables || {}, {});
  if (exec && typeof exec.subscribe === 'function') {
    return new Promise(function (resolve, reject) {
      var frames = [], settled = false, sub = null;
      var timer = setTimeout(function () {
        if (settled) return; settled = true;
        if (sub && typeof sub.unsubscribe === 'function') sub.unsubscribe();
        reject(new Error('Browser Relay request timed out'));
      }, timeoutMs);
      try {
        sub = exec.subscribe({
          next: function (value) { frames.push(value); },
          error: function (err) { if (settled) return; settled = true; clearTimeout(timer); reject(err instanceof Error ? err : new Error(String(err))); },
          complete: function () {
            if (settled) return; settled = true; clearTimeout(timer);
            var body = frames.length === 0 ? null : frames.length === 1 ? frames[0] : frames;
            resolve({ status: 200, body: body, finalUrl: window.location.href });
          }
        });
      } catch (subErr) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(subErr instanceof Error ? subErr : new Error(String(subErr)));
        }
      }
    });
  }
  return { status: 200, body: await Promise.resolve(exec), finalUrl: window.location.href };
})`;
}

/** Builds a browser script harvesting `Partial<TokenBundle>` safely from `window.require`. */
export function buildTokenHarvestScript(profile: WireProfile): string {
  const modules = JSON.stringify(profile.runtimeModules);
  return `(function () {
  ${REQUIRE_HELPER_JS}${JAZOEST_HELPER_JS}${SAFE_CALL_HELPER_JS}${LIVE_TOKEN_READER_JS}
  return readLiveTokens(${modules}, false);
})`;
}

/** Builds a Ruling #2 compliant module discovery script with Bootloader timeout and handle cleanup. */
export function buildDiscoveryScript(profile: WireProfile): string {
  const cfg = JSON.stringify({
    bootloaderModule: profile.runtimeModules.bootloader,
    relayFlagPrefix: profile.relayFlagPrefix,
  });
  return `(async function (args) {
  var cfg = ${cfg};
  ${REQUIRE_HELPER_JS}${SAFE_KEY_HELPER_JS}${DISCOVERY_EXTRACTOR_JS}
  if (!args || typeof args.friendlyName !== 'string' || !args.friendlyName) return { found: false, reason: 'Missing friendlyName' };
  if (typeof window === 'undefined' || typeof window.require !== 'function') return { found: false, reason: 'Runtime require is unavailable' };
  var candidates = [args.moduleHint || (args.friendlyName + '.graphql')];
  if (args.kind === 'query') candidates.push(args.friendlyName + '$Parameters');
  function findLoaded(extraArgs) {
    for (var i = 0; i < candidates.length; i += 1) {
      var found = extractDescriptor(tryRequire(candidates[i]), args, cfg.relayFlagPrefix);
      if (found) return found;
    }
    if (extraArgs) {
      for (var j = 0; j < extraArgs.length; j += 1) {
        var fromCb = extractDescriptor(extraArgs[j], args, cfg.relayFlagPrefix);
        if (fromCb) return fromCb;
      }
    }
    return null;
  }
  var existing = findLoaded(null);
  if (existing) return existing;
  if (!Array.isArray(args.entrypointHints) || args.entrypointHints.length === 0) return { found: false, reason: 'Operation module not loaded and no entrypointHints provided' };
  var bootloader = tryRequire(cfg.bootloaderModule);
  if (!bootloader || typeof bootloader.loadModules !== 'function') return { found: false, reason: 'Bootloader module is unavailable' };
  var timeoutMs = typeof args.timeoutMs === 'number' && args.timeoutMs > 0 ? args.timeoutMs : 10000;
  return new Promise(function (resolve) {
    var settled = false, handle = null, timer = null;
    function cleanup() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      if (handle && typeof handle.remove === 'function') { try { handle.remove(); } catch (_e) {} handle = null; }
    }
    function finish(result) { if (settled) return; settled = true; cleanup(); resolve(result); }
    timer = setTimeout(function () { finish({ found: false, reason: 'Timed out waiting for Bootloader.loadModules' }); }, timeoutMs);
    try {
      handle = bootloader.loadModules(args.entrypointHints.slice(), function () {
        var resolved = findLoaded(Array.prototype.slice.call(arguments));
        finish(resolved || { found: false, reason: 'Operation descriptor not found after Bootloader load' });
      }, 'metagraph_discover');
    } catch (err) {
      finish({ found: false, reason: err instanceof Error ? err.message : String(err) });
    } finally {
      if (settled) cleanup();
    }
  });
})`;
}
