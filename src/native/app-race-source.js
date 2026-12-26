// SPDX-License-Identifier: GPL-3.0-only
'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { normalizeDownloadQuality } = require('./download-quality');
const sourcePolicy = require('./source-policy');
const upstreamProbe = require('./upstream-probe');
const appSource = require('./app-source');
const playbackDevice = require('./playback-device');
const { throwIfAborted, boundedSignal, createAbortController, withAbort } = require('./request-signal');

const DEFAULT_EDGE_HOSTS = Object.freeze([
  'api5-normal-sinfonlineb.fqnovel.com',
  'api5-normal-sinfonlinea.fqnovel.com',
  'api5-normal-sinfonlinec.fqnovel.com',
  'api5-normal-hl.fqnovel.com',
  'api5-normal-lf.fqnovel.com',
  'api5-normal-lq.fqnovel.com',
  'api5-normal.fqnovel.com',
  'api3-normal-hl.fqnovel.com',
  'api3-normal-lq.fqnovel.com',
  'api3-normal-lf.fqnovel.com',
  'api3-normal-sinfonlinea.fqnovel.com',
  'api3-normal.fqnovel.com',
  'api-hl.fqnovel.com',
]);

const PRELOAD_EDGE_HOSTS = Object.freeze([
  'reading.snssdk.com',
  'api5-normal-sinfonlineb.fqnovel.com',
  'api5-normal-hl.fqnovel.com',
  'api5-normal-lf.fqnovel.com',
  'api5-normal-lq.fqnovel.com',
]);

const DEFAULT_ROUTE_KINDS = Object.freeze(['video_tab', 'preload', 'player', 'model']);
const POLICY_RACE_ROUTES = Object.freeze([
  { id: 'video_tab', order: 5, auth: 'player' },
  { id: 'preload_current', order: 10, auth: 'v5' },
  { id: 'player_b', order: 30, auth: 'v5' },
  { id: 'player_a', order: 40, auth: 'v5' },
  { id: 'model_0', order: 50, auth: 'v5' },
  { id: 'model_1', order: 60, auth: 'v5' },
  { id: 'legacy', order: 70, auth: 'player' },
]);
const POLICY_ROUTE_IDS = new Set(POLICY_RACE_ROUTES.map(route => route.id));
const hostKindOf = kind => kind === 'preload' || kind === 'preload_current' ? 'preload' : 'player';
const policyRouteIdOf = kind => (POLICY_ROUTE_IDS.has(kind) || sourcePolicy.isCustomRouteId(kind)) ? kind : ({
  preload: 'preload_current', player: 'player_b', model: 'model_0', legacy: 'legacy',
}[kind] || 'video_tab');

const DEFAULT_HEDGE_DELAYS_MS = Object.freeze([0, 1000, 2000]);
const DEFAULT_HOST_BASE_COOLDOWN_MS = 15000;
const DEFAULT_HOST_MAX_COOLDOWN_MS = 60000;
const DEFAULT_ROUTE_COOLDOWN_MS = 10 * 60 * 1000;
const DEFAULT_MODEL_CACHE_TTL_MS = 2 * 60 * 1000;
const DEFAULT_MODEL_CACHE_MAX = 64;

function createHostPicker({
  edgeHosts = DEFAULT_EDGE_HOSTS,
  preloadHosts = PRELOAD_EDGE_HOSTS,
  baseCooldownMs = DEFAULT_HOST_BASE_COOLDOWN_MS,
  maxCooldownMs = DEFAULT_HOST_MAX_COOLDOWN_MS,
  now = () => Date.now(),
} = {}) {
  const stats = new Map();
  let lastWinner = '';

  const entryOf = (host) => {
    let item = stats.get(host);
    if (!item) {
      item = { host, ok: 0, fails: 0, consecutiveFails: 0, ewmaMs: 0, cooldownUntil: 0 };
      stats.set(host, item);
    }
    return item;
  };

  const markGood = (host, elapsedMs = 0) => {
    const item = entryOf(host);
    item.ok += 1;
    item.consecutiveFails = 0;
    item.cooldownUntil = 0;
    const sample = Math.max(1, Number(elapsedMs) || 1);
    item.ewmaMs = item.ewmaMs ? Math.round(item.ewmaMs * 0.65 + sample * 0.35) : sample;
    lastWinner = host;
  };

  const markBad = (host) => {
    const item = entryOf(host);
    item.fails += 1;
    item.consecutiveFails += 1;
    const backoff = Math.min(maxCooldownMs, baseCooldownMs * (2 ** Math.min(3, item.consecutiveFails - 1)));
    item.cooldownUntil = now() + backoff;
    if (lastWinner === host) lastWinner = '';
  };

  const order = (routeKind = 'player') => {
    const pool = hostKindOf(routeKind) === 'preload' ? [...preloadHosts] : [...edgeHosts];
    const ts = now();
    const healthy = [];
    const cooling = [];
    for (const host of pool) {
      const item = entryOf(host);
      if (item.cooldownUntil > ts) cooling.push(item);
      else healthy.push(item);
    }
    healthy.sort((a, b) => {
      if (a.host === lastWinner) return -1;
      if (b.host === lastWinner) return 1;
      if (a.ewmaMs && b.ewmaMs) return a.ewmaMs - b.ewmaMs;
      if (a.ewmaMs) return -1;
      if (b.ewmaMs) return 1;
      return pool.indexOf(a.host) - pool.indexOf(b.host);
    });
    cooling.sort((a, b) => a.cooldownUntil - b.cooldownUntil);
    return [...healthy.map(x => x.host), ...cooling.map(x => x.host)];
  };

  const reset = () => {
    stats.clear();
    lastWinner = '';
  };

  return { order, markGood, markBad, reset, getLastWinner: () => lastWinner };
}

const BATCH_ROUTES = new Set(['preload', 'player', 'preload_current', 'player_b', 'player_a', 'legacy']);
const TRANSIENT_ERRORS = new Set(['EMPTY_RESPONSE', 'ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET',
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ERR_NETWORK']);

function transientFailure(error) {
  return error?.status === 408 || (error?.status >= 500 && error.status < 600) || TRANSIENT_ERRORS.has(error?.code);
}

function createAppRaceSource({
  buildRaceRequest = appSource.buildRaceRequest,
  requestJson = appSource.requestJson,
  resolveAppPlayModel = appSource.resolveAppPlayModel,
  registerDevice = playbackDevice.getPlaybackDevice || playbackDevice.registerPlaybackDevice,
  resetDevice,
  isAutoRotateEnabled,
  enqueuePlayback = appSource.enqueuePlayback,
  edgeHosts = DEFAULT_EDGE_HOSTS,
  preloadHosts = PRELOAD_EDGE_HOSTS,
  routeKinds = DEFAULT_ROUTE_KINDS,
  hedgeDelaysMs = DEFAULT_HEDGE_DELAYS_MS,
  routeCooldownMs = DEFAULT_ROUTE_COOLDOWN_MS,
  budgetMs = 11000,
  modelCacheTtlMs = DEFAULT_MODEL_CACHE_TTL_MS,
  modelCacheMax = DEFAULT_MODEL_CACHE_MAX,
  now = () => Date.now(),
} = {}) {
  const usesDefaultDevice = registerDevice === (playbackDevice.getPlaybackDevice || playbackDevice.registerPlaybackDevice);
  const resetPlaybackDeviceFn = typeof resetDevice === 'function'
    ? resetDevice
    : (usesDefaultDevice ? playbackDevice.resetPlaybackDevice : null);
  const autoRotateEnabledFn = typeof isAutoRotateEnabled === 'function'
    ? isAutoRotateEnabled
    : (usesDefaultDevice ? playbackDevice.isAutoRotateEnabled : null);
  const useDynamicPolicy = routeKinds === DEFAULT_ROUTE_KINDS && buildRaceRequest === appSource.buildRaceRequest;
  const hostPicker = createHostPicker({ edgeHosts, preloadHosts, now });
  const routeCooldownUntil = new Map();
  const modelCache = new Map();
  const inFlightBatch = new Map();
  let winningRoute = '';
  let policyRevision = sourcePolicy.getPolicy().revision;
  let generation = 0;
  let lastAutoRotateAt = 0;

  function syncPolicyRevision() {
    const revision = sourcePolicy.getPolicy().revision;
    if (revision === policyRevision) return;
    policyRevision = revision;
    generation++;
    winningRoute = '';
    routeCooldownUntil.clear();
    modelCache.clear();
    inFlightBatch.clear();
  }

  function activeRouteKinds() {
    return useDynamicPolicy
      ? sourcePolicy.applyRoutes(POLICY_RACE_ROUTES).map(route => route.id)
      : routeKinds;
  }

  function pickPlan(batch, kinds = activeRouteKinds()) {
    const ts = now();
    const enabled = kinds.filter(kind => sourcePolicy.route(policyRouteIdOf(kind))?.enabled !== false);
    const healthy = enabled.filter(kind => (routeCooldownUntil.get(kind) || 0) <= ts);
    const cooling = enabled.filter(kind => (routeCooldownUntil.get(kind) || 0) > ts);
    const priority = kind => kind === winningRoute ? 0 : batch && BATCH_ROUTES.has(kind) ? 1 : 2;
    healthy.sort((a, b) => priority(a) - priority(b));
    cooling.sort((a, b) => priority(a) - priority(b));
    const plan = [];
    const usedHosts = new Set();
    const usedPairs = new Set();
    const pushForKind = (kind) => {
      const policyRoute = sourcePolicy.route(policyRouteIdOf(kind));
      const isCustom = sourcePolicy.isCustomRouteId(kind);
      let pinnedHost = '';
      if (policyRoute?.url) {
        try { pinnedHost = new URL(policyRoute.url).hostname.toLowerCase(); } catch (_) {}
      }
      if (isCustom) {
        if (!pinnedHost || usedPairs.has(`${kind}:${pinnedHost}`)) return false;
        usedPairs.add(`${kind}:${pinnedHost}`);
        plan.push({ kind, host: pinnedHost });
        return true;
      }
      // One preferred route per host. A policy-pinned URL must never be sent to other hosts.
      const hosts = pinnedHost ? [pinnedHost] : hostPicker.order(hostKindOf(kind));
      const host = hosts.find(candidate => !usedHosts.has(candidate) && !usedPairs.has(`${kind}:${candidate}`));
      if (!host) return false;
      usedHosts.add(host);
      usedPairs.add(`${kind}:${host}`);
      plan.push({ kind, host });
      return true;
    };
    for (let round = 0; round < 3 && plan.length < 3; round++) {
      for (const kind of healthy) {
        pushForKind(kind);
        if (plan.length === 3) return plan;
      }
    }
    if (!plan.length) {
      for (const kind of cooling) {
        pushForKind(kind);
        if (plan.length === 3) return plan;
      }
    }
    return plan;
  }

  function modelOf(row) {
    const model = typeof row?.video_model === 'string' ? appSource.jsonBody(row.video_model) : row?.video_model;
    return model && typeof model === 'object' && !Array.isArray(model) ? model : null;
  }

  async function fetchAppRacePlayUrl(rawVid, options = {}) {
    throwIfAborted(options.signal);
    syncPolicyRevision();
    normalizeDownloadQuality(options.quality);
    const vid = String(rawVid || '').trim();
    if (!/^\d{1,30}$/.test(vid)) throw Object.assign(new Error('红果视频编号无效'), { code: 'INVALID_OPTIONS' });
    const contentType = String(options.contentType) === '1001' ? '1001' : '1004';
    const ids = Array.isArray(options.batchVids) ? options.batchVids.map(String).filter(id => /^\d{1,30}$/.test(id)) : [];
    const batch = [...new Set([vid, ...ids])].slice(0, 8);
    const epoch = generation;
    const revision = policyRevision;
    const keyOf = id => `${revision}:${contentType}:${id}`;
    const key = keyOf(vid);
    const deadline = now() + budgetMs;
    const outer = boundedSignal(options.signal, budgetMs);
    const { signal } = outer;
    const resolve = async (model, kind, host, attemptSignal) => {
      const parsed = await resolveAppPlayModel(model, vid, { ...options, sourceProvider: 'app_race' }, deadline, attemptSignal);
      throwIfAborted(attemptSignal);
      return { ...parsed, source: 'app', sourceProvider: 'app_race', raceRoute: kind, raceHost: host };
    };

    const run = async () => {
      throwIfAborted(signal);
      const plan = pickPlan(batch.length > 1, activeRouteKinds());
      if (!plan.length) throw Object.assign(new Error('未配置可用的竞速节点'), { code: 'NO_COMPATIBLE_SOURCE' });
      // Every wave shares the existing playback identity, pacing queue and cancellation budget.
      let sharedIdentity = null;
      let identityPromise = null;
      const ensureIdentity = () => {
        if (sharedIdentity) return Promise.resolve(sharedIdentity);
        if (!identityPromise) {
          identityPromise = Promise.resolve(registerDevice(requestJson, { signal })).then(id => {
            sharedIdentity = id;
            return id;
          });
        }
        return identityPromise;
      };
      const anyNeedsDevice = plan.some(({ kind }) => {
        if (!sourcePolicy.isCustomRouteId(kind)) return true;
        const cfg = sourcePolicy.route(kind);
        return Boolean(cfg?.auth && cfg.auth !== 'none');
      });
      if (anyNeedsDevice) {
        await ensureIdentity();
        throwIfAborted(signal);
      }
      const waves = createAbortController();
      const cancel = () => waves.abort();
      signal.addEventListener('abort', cancel, { once: true });
      let terminalError;
      const attempt = async ({ kind, host }, index) => {
        const wave = waves.signal;
        if (index) await delay(hedgeDelaysMs[index] ?? (index * 1000), undefined, { signal: wave });
        throwIfAborted(wave);
        const start = now();
        const routeCfg = sourcePolicy.route(policyRouteIdOf(kind));
        const isCustom = sourcePolicy.isCustomRouteId(kind);
        const needsDevice = !isCustom || Boolean(routeCfg?.auth && routeCfg.auth !== 'none');
        try {
          const identity = needsDevice ? await ensureIdentity() : null;
          throwIfAborted(wave);
          const route = buildRaceRequest(kind, identity, vid, contentType, isCustom ? '' : host, batch);
          const usePublicFetcher = Boolean(route?.allowPublicHost && requestJson === appSource.requestJson);
          const response = await (usePublicFetcher
            ? upstreamProbe.requestPublicJson(route.url, { method: route.method, headers: route.headers, data: route.body }, deadline, wave)
            : requestJson(route.url, { method: route.method, headers: route.headers, data: route.body }, deadline, wave));
          throwIfAborted(wave);
          if (isCustom || routeCfg?.extract) {
            const parsed = await upstreamProbe.extractPlayResultFromResponse(response, {
              vid,
              contentType,
              routeCfg,
              options: { ...options, sourceProvider: 'app_race' },
              deadline,
              signal: wave,
              resolveModelFn: resolveAppPlayModel,
            });
            throwIfAborted(wave);
            if (generation === epoch) {
              if (!isCustom) hostPicker.markGood(host, now() - start);
              winningRoute = kind;
              routeCooldownUntil.delete(kind);
            }
            return { ...parsed, source: 'app', sourceProvider: 'app_race', raceRoute: kind, raceHost: host };
          }
          const businessCode = Number(response?.Code || response?.code || response?.BaseResp?.StatusCode || 0);
          if (businessCode !== 0) throw Object.assign(new Error('App 多节点竞速接口拒绝请求'), { code: 'BUSINESS_REJECTED', businessCode });
          const entries = response?.data?.[contentType] ?? response?.data?.video_model_data ?? response?.data;
          const model = modelOf(entries?.[vid]);
          if (!model) throw Object.assign(new Error('App 多节点竞速未返回有效片源模型'), { code: 'MISSING_MODEL' });
          const parsed = await resolve(model, kind, host, wave);
          throwIfAborted(wave);
          if (generation === epoch) {
            hostPicker.markGood(host, now() - start);
            winningRoute = kind;
            routeCooldownUntil.delete(kind);
            for (const id of BATCH_ROUTES.has(kind) ? batch : [vid]) {
              const sibling = modelOf(entries[id]);
              if (!sibling) continue;
              const cacheKey = keyOf(id);
              if (modelCache.size >= modelCacheMax && !modelCache.has(cacheKey)) modelCache.delete(modelCache.keys().next().value);
              modelCache.set(cacheKey, { model: sibling, kind, host, expires: now() + modelCacheTtlMs });
            }
          }
          return parsed;
        } catch (error) {
          throwIfAborted(wave);
          if (!transientFailure(error) && !isCustom) {
            terminalError = error;
            cancel();
          } else if (generation === epoch) {
            if (!isCustom) hostPicker.markBad(host);
            if ((error.code === 'EMPTY_RESPONSE' || isCustom) && kind !== 'video_tab') {
              routeCooldownUntil.set(kind, now() + routeCooldownMs);
            }
          }
          throw error;
        }
      };
      try {
        const requests = plan.map((candidate, index) => Promise.resolve().then(() => attempt(candidate, index)));
        return await withAbort(Promise.any(requests), waves.signal);
      } catch (error) {
        throwIfAborted(signal);
        const finalError = terminalError || error.errors?.at(-1) || error;
        const hardRestriction = [401, 403, 429].includes(Number(finalError?.status))
          || finalError?.code === 'BUSINESS_REJECTED'
          || (finalError?.code === 'DEVICE_REGISTRATION_FAILED'
            && !['TIMEOUT', 'NETWORK_ERROR'].includes(String(finalError?.registrationFailure || '')));
        if (resetPlaybackDeviceFn && (hardRestriction || finalError?.code === 'EMPTY_RESPONSE')) {
          const ts = now();
          if (hardRestriction || ts - lastAutoRotateAt >= 30000) {
            lastAutoRotateAt = ts;
            resetPlaybackDeviceFn({ rotateProfile: autoRotateEnabledFn ? autoRotateEnabledFn() !== false : true });
            routeCooldownUntil.clear();
            modelCache.clear();
          }
        }
        throw finalError;
      } finally {
        signal.removeEventListener('abort', cancel);
        cancel();
      }
    };

    const registered = [];
    let pending;
    try {
      if (options.bypassCache !== true) {
        const existing = inFlightBatch.get(key);
        if (existing) {
          try { await withAbort(existing, signal); }
          catch (error) {
            throwIfAborted(signal);
            if (error.code !== 'ERR_CANCELED') throw error;
          }
        }
        const cached = modelCache.get(key);
        if (cached && cached.expires > now()) {
          try {
            // A cached model may still require a network lookup for stream metadata.
            const parse = () => resolve(cached.model, cached.kind, cached.host, signal);
            const result = cached.model.fallback_api ? await enqueuePlayback(signal, parse) : await parse();
            return { ...result, raceBatchHit: true };
          } catch (error) {
            modelCache.delete(key);
            throwIfAborted(signal);
            if (!transientFailure(error)) throw error;
          }
        }
      }
      pending = enqueuePlayback(signal, run);
      for (const id of batch) {
        const k = keyOf(id);
        if (!inFlightBatch.has(k)) {
          inFlightBatch.set(k, pending);
          registered.push(k);
        }
      }
      return await pending;
    } finally {
      outer.dispose();
      for (const k of registered) if (inFlightBatch.get(k) === pending) inFlightBatch.delete(k);
    }
  }

  function reset() {
    generation++;
    policyRevision = sourcePolicy.getPolicy().revision;
    hostPicker.reset();
    modelCache.clear();
    inFlightBatch.clear();
    routeCooldownUntil.clear();
    winningRoute = '';
  }

  return { fetchAppRacePlayUrl, reset };
}

const defaultInstance = createAppRaceSource();

module.exports = {
  DEFAULT_EDGE_HOSTS,
  PRELOAD_EDGE_HOSTS,
  DEFAULT_ROUTE_KINDS,
  createHostPicker,
  createAppRaceSource,
  fetchAppRacePlayUrl: defaultInstance.fetchAppRacePlayUrl,
  reset: defaultInstance.reset,
};
