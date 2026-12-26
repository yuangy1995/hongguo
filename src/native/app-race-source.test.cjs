const assert = require('node:assert/strict');
const { test } = require('node:test');
const { gunzipSync } = require('node:zlib');
const sourcePolicy = require('./source-policy');
const {
  createHostPicker,
  createAppRaceSource,
} = require('./app-race-source');

test('hostPicker prioritizes fastest winner and demotes cooling hosts', () => {
  let clock = 1000;
  const picker = createHostPicker({
    edgeHosts: ['h1.fqnovel.com', 'h2.fqnovel.com', 'h3.fqnovel.com'],
    baseCooldownMs: 10000,
    now: () => clock,
  });

  assert.deepEqual(picker.order('player'), ['h1.fqnovel.com', 'h2.fqnovel.com', 'h3.fqnovel.com']);
  picker.markBad('h1.fqnovel.com');
  assert.equal(picker.order('player')[2], 'h1.fqnovel.com');

  picker.markGood('h3.fqnovel.com', 120);
  assert.equal(picker.order('player')[0], 'h3.fqnovel.com');

  clock += 15000;
  // Cooldown expired; h3 still leads as lastWinner.
  assert.equal(picker.order('player')[0], 'h3.fqnovel.com');
});

test('appRaceSource hedges slow primary, aborts loser, and remembers winning route/host', async () => {
  let regSeq = 0;
  const abortedWaves = [];
  const calls = [];

  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    edgeHosts: ['slow.fqnovel.com', 'fast.fqnovel.com', 'third.fqnovel.com'],
    preloadHosts: ['slow.snssdk.com', 'fast.fqnovel.com'],
    routeKinds: ['preload', 'video_tab', 'player'],
    hedgeDelaysMs: [0, 30, 200],
    registerDevice: async () => {
      regSeq += 1;
      return { device_id: `100${regSeq}`, iid: `200${regSeq}`, cdid: `00000000-0000-4000-8000-00000000000${regSeq}` };
    },
    buildRaceRequest: (kind, identity, vid, _ct, host) => ({
      url: `https://${host}/${kind}?vid=${vid}&did=${identity.device_id}`,
      method: kind === 'video_tab' ? 'GET' : 'POST',
      headers: {},
      body: null,
    }),
    requestJson: (url, _opts, _deadline, signal) => new Promise((resolve, reject) => {
      calls.push(url);
      if (url.includes('slow.snssdk.com')) {
        signal.addEventListener('abort', () => {
          abortedWaves.push(url);
          reject(Object.assign(new Error('aborted'), { code: 'ERR_CANCELED' }));
        }, { once: true });
        return;
      }
      setTimeout(() => {
        if (signal.aborted) return;
        resolve({
          code: 0,
          data: {
            '1004': {
              '123456': {
                video_model: { video_list: { v1: { main_url: 'https://v.fqnovelvod.com/ok.mp4' } } },
              },
            },
          },
        });
      }, 15);
    }),
    resolveAppPlayModel: async (_model, vid) => ({
      url: 'https://v.fqnovelvod.com/ok.mp4',
      codec: 'h264',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });

  const res1 = await race.fetchAppRacePlayUrl('123456');
  assert.equal(res1.url, 'https://v.fqnovelvod.com/ok.mp4');
  assert.equal(res1.sourceProvider, 'app_race');
  assert.equal(res1.raceRoute, 'video_tab');
  assert.equal(abortedWaves.length, 1);
  assert.ok(abortedWaves[0].includes('slow.snssdk.com'));

  // Second call (bypassing model cache) should go straight to the remembered winning route (video_tab) first.
  const callsBefore = calls.length;
  const res2 = await race.fetchAppRacePlayUrl('123456', { bypassCache: true });
  assert.equal(res2.raceRoute, 'video_tab');
  assert.ok(calls[callsBefore].includes('/video_tab?'));
});

test('appRaceSource waits for the second wave after EMPTY_RESPONSE without changing identity', async () => {
  let regSeq = 0;
  const calls = [];
  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    edgeHosts: ['bad.fqnovel.com', 'good.fqnovel.com'],
    preloadHosts: ['bad.snssdk.com'],
    routeKinds: ['preload', 'player'],
    hedgeDelaysMs: [0, 20],
    registerDevice: async () => {
      regSeq += 1;
      return { device_id: `300${regSeq}`, iid: `400${regSeq}`, cdid: `00000000-0000-4000-8000-00000000000${regSeq}` };
    },
    buildRaceRequest: (kind, identity, vid, _ct, host) => ({
      url: `https://${host}/${kind}?vid=${vid}&did=${identity.device_id}`,
      method: 'POST',
      headers: {},
      body: null,
    }),
    requestJson: async (url) => {
      calls.push(url);
      if (url.includes('bad.snssdk.com')) {
        throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE', status: 200 });
      }
      return {
        code: 0,
        data: { '1004': { '999': { video_model: { video_list: { v1: {} } } } } },
      };
    },
    resolveAppPlayModel: async (_model, vid) => ({
      url: 'https://v.fqnovelvod.com/fast.mp4',
      codec: 'hevc',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });

  const started = Date.now();
  const res = await race.fetchAppRacePlayUrl('999');
  assert.equal(res.url, 'https://v.fqnovelvod.com/fast.mp4');
  assert.ok(Date.now() - started >= 15);
  assert.equal(regSeq, 1);
  assert.equal(calls.length, 2);
});

test('appRaceSource caches sibling models from batchVids so subsequent episodes skip network', async () => {
  let networkCalls = 0;
  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    edgeHosts: ['fast.fqnovel.com'],
    preloadHosts: ['fast.snssdk.com'],
    routeKinds: ['preload'],
    registerDevice: async () => ({
      device_id: '5001',
      iid: '6001',
      cdid: '00000000-0000-4000-8000-000000000001',
    }),
    buildRaceRequest: (kind, identity, vid, _ct, host, batchVids) => ({
      url: `https://${host}/${kind}?vids=${(batchVids || [vid]).join(',')}`,
      method: 'POST',
      headers: {},
      body: null,
    }),
    requestJson: async () => {
      networkCalls += 1;
      return {
        code: 0,
        data: {
          '1004': {
            '101': { video_model: { video_id: 'v101', video_list: { a: {} } } },
            '102': { video_model: { video_id: 'v102', video_list: { a: {} } } },
            '103': { video_model: { video_id: 'v103', video_list: { a: {} } } },
          },
        },
      };
    },
    resolveAppPlayModel: async (model, vid) => ({
      url: `https://v.fqnovelvod.com/${model.video_id}.mp4`,
      codec: 'h264',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });

  const r1 = await race.fetchAppRacePlayUrl('101', { batchVids: ['101', '102', '103'] });
  const r2 = await race.fetchAppRacePlayUrl('102');
  const r3 = await race.fetchAppRacePlayUrl('103');

  assert.equal(networkCalls, 1);
  assert.equal(r1.url, 'https://v.fqnovelvod.com/v101.mp4');
  assert.equal(r2.url, 'https://v.fqnovelvod.com/v102.mp4');
  assert.equal(r2.raceBatchHit, true);
  assert.equal(r3.url, 'https://v.fqnovelvod.com/v103.mp4');
  assert.equal(r3.raceBatchHit, true);
});

test('appRaceSource coalesces concurrent sibling episode requests onto one in-flight batch call', async () => {
  let networkCalls = 0;
  const routesUsed = [];
  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    edgeHosts: ['fast.fqnovel.com'],
    preloadHosts: ['fast.snssdk.com'],
    routeKinds: ['video_tab', 'preload'],
    hedgeDelaysMs: [0, 5000],
    registerDevice: async () => ({
      device_id: '7001',
      iid: '8001',
      cdid: '00000000-0000-4000-8000-000000000001',
    }),
    buildRaceRequest: (kind, identity, vid, _ct, host, batchVids) => {
      routesUsed.push(kind);
      return {
        url: `https://${host}/${kind}?vids=${(batchVids || [vid]).join(',')}`,
        method: 'POST',
        headers: {},
        body: null,
      };
    },
    requestJson: async () => {
      networkCalls += 1;
      await new Promise(r => setTimeout(r, 30));
      return {
        code: 0,
        data: {
          '1004': {
            '201': { video_model: { video_id: 'v201', video_list: { a: {} } } },
            '202': { video_model: { video_id: 'v202', video_list: { a: {} } } },
            '203': { video_model: { video_id: 'v203', video_list: { a: {} } } },
          },
        },
      };
    },
    resolveAppPlayModel: async (model, vid) => ({
      url: `https://v.fqnovelvod.com/${model.video_id}.mp4`,
      codec: 'h264',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });

  const [r1, r2, r3] = await Promise.all([
    race.fetchAppRacePlayUrl('201', { batchVids: ['201', '202', '203'] }),
    race.fetchAppRacePlayUrl('202', { batchVids: ['202', '203'] }),
    race.fetchAppRacePlayUrl('203'),
  ]);

  assert.equal(networkCalls, 1);
  assert.equal(routesUsed[0], 'preload', 'batch request should prioritize batch-capable route over video_tab');
  assert.equal(r1.url, 'https://v.fqnovelvod.com/v201.mp4');
  assert.equal(r2.url, 'https://v.fqnovelvod.com/v202.mp4');
  assert.equal(r2.raceBatchHit, true);
  assert.equal(r3.url, 'https://v.fqnovelvod.com/v203.mp4');
  assert.equal(r3.raceBatchHit, true);
});

test('appRaceSource cools down EMPTY_RESPONSE batch routes so subsequent batch calls start with healthy video_tab', async () => {
  let clock = 1000;
  let regSeq = 0;
  const routesUsed = [];
  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    edgeHosts: ['h1.fqnovel.com', 'h2.fqnovel.com', 'h3.fqnovel.com'],
    preloadHosts: ['p1.snssdk.com'],
    routeKinds: ['preload', 'player', 'video_tab'],
    hedgeDelaysMs: [0, 20, 40],
    routeCooldownMs: 60000,
    now: () => clock,
    registerDevice: async () => {
      regSeq += 1;
      return { device_id: `900${regSeq}`, iid: `910${regSeq}`, cdid: `00000000-0000-4000-8000-00000000000${regSeq}` };
    },
    buildRaceRequest: (kind, identity, vid, _ct, host) => {
      routesUsed.push(kind);
      return { url: `https://${host}/${kind}?vid=${vid}`, method: kind === 'video_tab' ? 'GET' : 'POST', headers: {}, body: null };
    },
    requestJson: async (url) => {
      if (url.includes('/preload?') || url.includes('/player?')) {
        throw Object.assign(new Error('empty'), { code: 'EMPTY_RESPONSE', status: 200 });
      }
      const vid = new URL(url).searchParams.get('vid');
      return { code: 0, data: { '1004': { [vid]: { video_model: { video_id: `v${vid}`, video_list: { a: {} } } } } } };
    },
    resolveAppPlayModel: async (model, vid) => ({
      url: `https://v.fqnovelvod.com/${model.video_id}.mp4`,
      codec: 'hevc',
      width: 1920,
      height: 1080,
      quality: '1080p',
      vid,
    }),
  });

  const r1 = await race.fetchAppRacePlayUrl('301', { batchVids: ['301', '302'] });
  assert.equal(r1.raceRoute, 'video_tab');
  const countBefore = routesUsed.length;

  clock += 1000;
  const r2 = await race.fetchAppRacePlayUrl('302', { batchVids: ['302', '303'] });
  assert.equal(r2.raceRoute, 'video_tab');
  assert.equal(routesUsed[countBefore], 'video_tab', 'should skip cooling preload/player and start directly on video_tab');
});


test('appRaceSource stops all pending waves after access denial, policy rejection or rate limiting', async () => {
  for (const denied of [{ status: 401 }, { status: 403 }, { status: 429 }, { code: 'BUSINESS_REJECTED' }, { code: 'SECURITY_BLOCKED' }]) {
    let requests = 0;
    const race = createAppRaceSource({
      enqueuePlayback: (_signal, work) => work(),
      registerDevice: async () => ({}),
      buildRaceRequest: () => ({}),
      requestJson: async () => {
        requests++;
        if (denied.code === 'BUSINESS_REJECTED') return { Code: 110001 };
        throw Object.assign(new Error('denied'), denied);
      },
    });
    await assert.rejects(race.fetchAppRacePlayUrl('101'), denied);
    assert.equal(requests, 1);
  }
});

test('appRaceSource cancels a stalled request and releases its queue slot', async () => {
  const controller = new AbortController();
  let started;
  const first = new Promise(resolve => { started = resolve; });
  const race = createAppRaceSource({
    registerDevice: async () => ({}),
    buildRaceRequest: () => ({}),
    requestJson: async (_url, _config, _deadline, signal) => {
      started(signal);
      return new Promise(() => {});
    },
  });
  const pending = race.fetchAppRacePlayUrl('101', { signal: controller.signal });
  const wave = await first;
  controller.abort();
  await assert.rejects(pending, { code: 'ERR_CANCELED' });
  assert.equal(wave.aborted, true);
});

test('a synchronous route validation failure ends all waves without transport', async () => {
  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    registerDevice: async () => ({}),
    buildRaceRequest: () => { throw Object.assign(new Error('invalid'), { code: 'SECURITY_BLOCKED' }); },
    requestJson: () => assert.fail('invalid route reached transport'),
  });
  await assert.rejects(race.fetchAppRacePlayUrl('203'), { code: 'SECURITY_BLOCKED' });
});

test('production request and model adapters only cache requested siblings and reset on demand', async () => {
  const { gunzipSync } = require('node:zlib');
  const requests = [];
  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    registerDevice: async () => ({ device_id: '1000000000000001', iid: '1000000000000002', cdid: 'fixture' }),
    routeKinds: ['preload'],
    requestJson: async (url, config) => {
      assert.equal(new URL(url).hostname, 'reading.snssdk.com');
      const payload = JSON.parse(gunzipSync(config.data));
      requests.push(payload.mixed_video_id_map['1001']);
      const entries = {};
      for (const vid of ['301', '302', '303']) entries[vid] = { video_model: JSON.stringify({
        video_list: [{ main_url: `https://qznovelvod.com/${vid}.mp4`, encrypt: false, codec_type: 'h264', width: 1080, height: 1920 }],
      }) };
      return { code: 0, data: { '1001': entries } };
    },
  });
  const opts = { contentType: '1001' };
  const first = await race.fetchAppRacePlayUrl('301', { ...opts, batchVids: ['301', '302', 'bad'] });
  assert.equal(first.sourceProvider, 'app_race');
  assert.equal(first.url, 'https://qznovelvod.com/301.mp4');
  assert.equal((await race.fetchAppRacePlayUrl('302', opts)).raceBatchHit, true);
  await race.fetchAppRacePlayUrl('303', opts);
  race.reset();
  await race.fetchAppRacePlayUrl('302', opts);
  assert.deepEqual(requests, [['301', '302'], ['303'], ['302']]);
});

test('source policy updates apply immediately to race order, fields, auth and cached models', async () => {
  const calls = [];
  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    edgeHosts: ['api5-normal-sinfonlinea.fqnovel.com', 'api5-normal-sinfonlineb.fqnovel.com'],
    preloadHosts: ['reading.snssdk.com'],
    hedgeDelaysMs: [0, 5000, 5000],
    registerDevice: async () => ({
      device_id: '9001', iid: '9101', cdid: '00000000-0000-4000-8000-000000000009',
    }),
    requestJson: async (url, options) => {
      calls.push({ url, method: options.method, headers: options.headers, body: options.data });
      return { code: 0, data: { '1004': { '555': { video_model: { video_id: 'v555' } } } } };
    },
    resolveAppPlayModel: async (_model, vid) => ({
      url: 'https://v.fqnovelvod.com/555.mp4',
      codec: 'h264',
      width: 1080,
      height: 1920,
      quality: '1080p',
      vid,
    }),
  });
  try {
    sourcePolicy.setPolicy(sourcePolicy.normalizePolicy({
      revision: 2,
      routes: [
        { id: 'video_tab', enabled: false }, { id: 'player_b', enabled: false },
        { id: 'player_a', enabled: false }, { id: 'model_0', enabled: false },
        { id: 'model_1', enabled: false }, { id: 'legacy', enabled: false },
        {
          id: 'preload_current', order: 0, auth: 'v5',
          url: 'https://reading.snssdk.com/novel/player/multi_video_model/preload/v1',
          values: { version_code: '75555', version_name: '7.5.5.55' },
          body: { 'biz_param.device_level': 4 },
        },
      ],
    }));
    const first = await race.fetchAppRacePlayUrl('555');
    assert.equal(first.raceRoute, 'preload_current');
    const firstUrl = new URL(calls[0].url);
    assert.equal(firstUrl.hostname, 'reading.snssdk.com');
    assert.equal(firstUrl.searchParams.get('version_code'), '75555');
    assert.equal(JSON.parse(gunzipSync(calls[0].body)).biz_param.device_level, 4);
    assert.ok(calls[0].headers['x-medusa']);

    sourcePolicy.setPolicy(sourcePolicy.normalizePolicy({
      revision: 3,
      routes: [
        { id: 'preload_current', enabled: false },
        { id: 'player_b', enabled: false }, { id: 'player_a', enabled: false },
        { id: 'model_0', enabled: false }, { id: 'model_1', enabled: false },
        { id: 'legacy', enabled: false },
        {
          id: 'video_tab', order: 0, auth: 'v5',
          url: 'https://api5-normal-sinfonlinea.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/',
          values: { version_code: '76666', version_name: '7.6.6.66' },
        },
      ],
    }));
    const before = calls.length;
    const second = await race.fetchAppRacePlayUrl('555');
    assert.equal(second.raceRoute, 'video_tab');
    assert.equal(second.raceBatchHit, undefined, 'policy revision change must invalidate cached models');
    const secondUrl = new URL(calls[before].url);
    assert.equal(secondUrl.pathname, '/reading/bookapi/video_tab/multi_video_model/v1/');
    assert.equal(secondUrl.searchParams.get('version_code'), '76666');
    assert.ok(calls[before].headers['x-medusa'], 'policy revision > 1 must activate current V5 video_tab auth');
  } finally {
    sourcePolicy.setPolicy(null);
  }
});

test('appRaceSource supports v2 custom routes with auth=none and extract without device registration', async () => {
  let registered = 0;
  const calls = [];
  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    hedgeDelaysMs: [0, 5000, 5000],
    registerDevice: async () => {
      registered += 1;
      return { device_id: '9001', iid: '9101', cdid: '00000000-0000-4000-8000-000000000009' };
    },
    requestJson: async (url, options) => {
      calls.push({ url, method: options.method });
      return { code: 0, result: { play_url: 'https://cdn.example.com/custom-1080.mp4', codec: 'h264', width: 1080, height: 1920 } };
    },
  });
  try {
    sourcePolicy.setPolicy(sourcePolicy.normalizePolicy({
      revision: 4,
      routes: [
        { id: 'video_tab', enabled: false }, { id: 'preload_current', enabled: false },
        { id: 'player_b', enabled: false }, { id: 'player_a', enabled: false },
        { id: 'model_0', enabled: false }, { id: 'model_1', enabled: false },
        { id: 'legacy', enabled: false },
        {
          id: 'custom_mirror', order: 0, auth: 'none', method: 'GET',
          url: 'https://api.example.com/v1/play',
          values: { vid: '{{vid}}' },
          extract: { playUrlPath: 'result.play_url', codecPath: 'result.codec', widthPath: 'result.width', heightPath: 'result.height' },
        },
      ],
    }));
    const res = await race.fetchAppRacePlayUrl('778899');
    assert.equal(registered, 0, 'auth=none custom route must skip Hongguo device registration');
    assert.equal(res.raceRoute, 'custom_mirror');
    assert.equal(res.url, 'https://cdn.example.com/custom-1080.mp4');
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0].url).origin + new URL(calls[0].url).pathname, 'https://api.example.com/v1/play');
    assert.equal(new URL(calls[0].url).searchParams.get('vid'), '778899');
  } finally {
    sourcePolicy.setPolicy(null);
  }
});

test('appRaceSource auto-rotates device fingerprint on access denial or all-empty waves with debounce', async () => {
  let clock = 50_000, resets = 0, autoRotate = true, failWith = { code: 'EMPTY_RESPONSE', status: 200 };
  const race = createAppRaceSource({
    enqueuePlayback: (_signal, work) => work(),
    edgeHosts: ['h1.fqnovel.com'],
    preloadHosts: ['p1.snssdk.com'],
    routeKinds: ['preload'],
    hedgeDelaysMs: [0],
    now: () => clock,
    isAutoRotateEnabled: () => autoRotate,
    resetDevice: ({ rotateProfile } = {}) => { if (rotateProfile) resets += 1; },
    registerDevice: async () => ({ device_id: '7001', iid: '8001', cdid: '00000000-0000-4000-8000-000000000001' }),
    buildRaceRequest: (kind, _id, vid, _ct, host) => ({ url: `https://${host}/${kind}?vid=${vid}`, method: 'POST', headers: {}, body: null }),
    requestJson: async () => { throw Object.assign(new Error('fail'), failWith); },
  });

  await assert.rejects(race.fetchAppRacePlayUrl('901'), { code: 'EMPTY_RESPONSE' });
  assert.equal(resets, 1);

  clock += 5_000;
  await assert.rejects(race.fetchAppRacePlayUrl('902'), { code: 'EMPTY_RESPONSE' });
  assert.equal(resets, 1, 'EMPTY_RESPONSE rotation must debounce within 30 seconds');

  failWith = { status: 403 };
  await assert.rejects(race.fetchAppRacePlayUrl('903'), { status: 403 });
  assert.equal(resets, 2, 'HTTP 403 hard restriction must rotate immediately');

  clock += 30_000;
  failWith = { code: 'EMPTY_RESPONSE', status: 200 };
  autoRotate = false;
  await assert.rejects(race.fetchAppRacePlayUrl('904'), { code: 'EMPTY_RESPONSE' });
  assert.equal(resets, 2, 'rotation must respect disabled autoRotate setting');

  clock += 30_000;
  autoRotate = true;
  await assert.rejects(race.fetchAppRacePlayUrl('905'), { code: 'EMPTY_RESPONSE' });
  assert.equal(resets, 3);
});
