// Focused 3.7 checks: family grouping, detection scopes, single-row refresh and split errors.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');

const source = path.resolve(__dirname, '../main.js');
const req = createRequire(source);
const baseTitle = '聚宝仙盆之杂灵根才是真BOSS';

function fixture({ failId = '', now = Date.now(), remoteSeries = [], seasons = [1, 2, 3], notify = false, fetchWait } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-history-37-'));
  const handlers = {}, queries = [], fetches = [], notifications = [];
  const seriesList = seasons.map(season => ({
    series_id: `hema:${season}`,
    series_title: `${baseTitle}${season === 1 ? '' : `第${season}季`}`,
    total: 10,
    episodes: Array.from({ length: 10 }, (_, index) => ({ vid_index: index + 1, vid: `${season}-${index + 1}` })),
  }));
  const playback = Object.fromEntries(seriesList.map((item, index) => [item.series_id, {
    watched: true, vid_index: 1, currentTime: 5, updatedAt: now - index,
    knownTotal: 10, acknowledgedTotal: 10, completedEpisode: index === 0 ? 10 : 0,
    lastCheckedAt: now - 7 * 60 * 60 * 1000, lastSequelCheckAt: 1,
  }]));
  const app = new EventEmitter();
  Object.assign(app, { getVersion: () => '3.7.0', getPath: () => dir, commandLine: { appendSwitch() {} },
    requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }) });
  const electron = { app, Notification: class {
    static isSupported() { return true; }
    constructor(options) { this.options = options; }
    on() {}
    show() { notifications.push(this.options); }
  }, ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    protocol: { registerSchemesAsPrivileged() {} } };
  const store = {
    getSettings: () => ({ watch_updates_enabled: true, watch_notifications_enabled: notify }),
    getPlayback: () => structuredClone(playback),
    savePlayback: next => { Object.keys(playback).forEach(key => delete playback[key]); Object.assign(playback, structuredClone(next)); },
    updatePlayback: updater => {
      const next = structuredClone(playback);
      const result = updater(next);
      Object.keys(playback).forEach(key => delete playback[key]);
      Object.assign(playback, next);
      return result;
    },
    saveSeries() {},
  };
  const hongguo = {
    fetchEpisodeList: async id => {
      fetches.push(String(id));
      await fetchWait;
      if (String(id) === failId) throw new Error('分集接口超时');
      return structuredClone(seriesList.find(item => item.series_id === String(id)));
    },
  };
  const hongguoSearch = {
    searchHongguo: async keyword => {
      queries.push(String(keyword));
      const results = String(keyword).toLowerCase() === baseTitle.toLowerCase() ? [...seriesList, ...remoteSeries] : [];
      return { results, total: results.length, page: 1, totalPages: 1, hasMore: false };
    },
  };
  const overrides = {
    electron, './src/store': store, './src/native/hongguo': hongguo,
    './src/native/hongguo-search': hongguoSearch,
    './src/native/xifan': { search: async () => ({ success: true, results: [] }) },
    './src/native/hema': { search: async keyword => ({ success: true, ...(await hongguoSearch.searchHongguo(keyword)) }) },
  };
  const context = vm.createContext({
    require: name => overrides[name] || req(name), __dirname: path.dirname(source), process,
    console: { log() {}, warn() {}, error() {} }, Buffer, URL, Response, Request, Headers,
    AbortController, setTimeout, clearTimeout,
  });
  vm.runInContext(fs.readFileSync(source, 'utf8'), context, { filename: source });
  require('./fixtures/trusted-ipc.cjs')(context, handlers);
  context.fixture = seriesList;
  vm.runInContext('seriesRegistry = fixture', context);
  return {
    playback, queries, fetches, handlers, notifications,
    refresh: options => handlers['refresh-watch-history']({}, options),
    autoRefresh: () => vm.runInContext('refreshWatchHistory()', context),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('3.7 batch checks every season for episodes without heuristic sequel searches', async () => {
  const h = fixture();
  try {
    const result = await h.refresh({ scope: 'all' });
    assert.equal(result.checked, 3);
    assert.deepEqual(h.fetches.sort(), ['hema:1', 'hema:2', 'hema:3']);
    assert.deepEqual(h.queries, [], 'background refresh no longer runs heuristic sequel title searches');
  } finally { h.cleanup(); }
});

test('#97 stale saved sequel candidates never produce updates or red dots in history rows', async () => {
  const missing = { series_id: 'hema:2', series_title: baseTitle + '第2季' };
  const h = fixture({ seasons: [1, 3, 4], notify: true });
  try {
    h.playback['hema:1'].sequels = [missing];
    const cached = (await h.handlers['get-watch-history']({})).results;
    assert.ok(cached.every(row => row.sequels.length === 0));
    assert.ok(cached.every(row => !row.hasUpdates));
    await h.refresh({ scope: 'all' });
    assert.equal(h.notifications.length, 0);
  } finally { h.cleanup(); }
});

test('#97 late checks preserve concurrent playback progress', async () => {
  let finish;
  const fetchWait = new Promise(resolve => { finish = resolve; });
  const h = fixture({ seasons: [1, 3, 4, 5], notify: true, fetchWait });
  delete h.playback['hema:5'];
  try {
    const pending = h.refresh({ scope: 'all' });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(h.fetches.length, 'the request must start before playback changes');
    h.playback['hema:5'] = { ...h.playback['hema:4'], vid_index: 3, currentTime: 42, updatedAt: Date.now() };
    finish();
    await pending;
    assert.equal(h.playback['hema:5'].currentTime, 42, 'late checks must preserve concurrent playback');
  } finally { finish(); h.cleanup(); }
});

test('3.7 latest scope touches only the latest season row', async () => {
  const latest = fixture();
  try {
    assert.equal((await latest.refresh({ scope: 'latest' })).checked, 1);
    assert.deepEqual(latest.fetches, ['hema:3']);
  } finally { latest.cleanup(); }
});

test('3.7 completed low seasons skip automatic 6-hour checks but remain included in forced full checks', async () => {
  const h = fixture();
  try {
    assert.equal((await h.autoRefresh()).checked, 2);
    assert.deepEqual(h.fetches.sort(), ['hema:2', 'hema:3']);
    assert.equal((await h.refresh({ scope: 'all' })).checked, 3);
    assert.ok(h.fetches.includes('hema:1'));
  } finally { h.cleanup(); }
});

test('forced history refresh waits for the automatic run and honors its requested scope', async () => {
  let finish;
  const fetchWait = new Promise(resolve => { finish = resolve; });
  const h = fixture({ fetchWait });
  try {
    const automatic = h.autoRefresh();
    while (h.fetches.length < 2) await new Promise(resolve => setImmediate(resolve));
    const forced = h.refresh({ scope: 'latest' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.fetches.length, 2, 'forced scope must wait for the automatic refresh');
    finish();
    const [, result] = await Promise.all([automatic, forced]);
    assert.equal(result.scope, 'latest');
    assert.equal(result.checked, 1);
    assert.equal(h.fetches.filter(id => id === 'hema:3').length, 2);
  } finally { finish(); h.cleanup(); }
});

test('3.7 episode failures are recorded cleanly per row', async () => {
  const h = fixture({ failId: 'hema:2' });
  try {
    const result = await h.refresh({ scope: 'all' });
    assert.equal(result.checked, 2);
    assert.equal(result.failed, 1);
    assert.match(h.playback['hema:2'].lastEpisodeCheckError, /超时/);
    assert.equal(h.playback['hema:2'].lastSequelCheckError, '');
    assert.equal(h.playback['hema:1'].lastEpisodeCheckError, '');
  } finally { h.cleanup(); }
});

test('official season membership groups renamed Hongguo seasons without fuzzy title matching', () => {
  const { listHistory, familyKey } = require('../src/native/watch-history');
  const original = { series_id: '1000011', series_title: '游戏入侵：普攻加血一箭亿万伤屠戮神明' };
  for (const suffix of ['第2季', '第二季', '2季', '二部', '（第二季）', '(2部)', 'season 2']) {
    const next = { series_id: '1000030', series_title: original.series_title + suffix };
    assert.equal(familyKey(next), '', suffix);
  }
  const first = { series_id: '1000100', series_title: '南天门计划：天阙', season: 1, playable: true };
  const second = { series_id: '1000200', series_title: '镇辰', season: 2, playable: true };
  const family = [first, second].map(entry => ({ ...entry, officialSeasons: [first, second], total: 1 }));
  assert.equal(familyKey(family[0]), familyKey(family[1]));
  const seenFamily = Object.fromEntries(family.map(item => [item.series_id, { vid_index: 1, currentTime: 1, updatedAt: 100 }]));
  const grouped = listHistory(family, seenFamily);
  assert.equal(grouped[0].hasHigherSeason, true);
  assert.equal(grouped[1].isLatestSeason, true);
  assert.equal(grouped[0].hasUpdates, false, 'a watched upper season must not be an unread sequel');
});

test('official season cache groups cloud-only Hongguo rows and selects same-title candidates without guessing family', () => {
  const {
    recordOfficialSeasons,
    indexOfficialSeasons,
    applyOfficialSeasons,
    officialSeasonCandidates,
  } = require('../src/native/watch-history');
  const { groupHistory } = require('../src/components/historyGroups.mjs');
  const cloudRows = [
    { series_id: '7500000000000000006', series_title: '黑塔：从超忆症开始成神第六季', updatedAt: 300, account: true, hasLocal: false },
    { series_id: '7500000000000000005', series_title: '黑塔：从超忆症开始成神第五季', updatedAt: 200, account: true, hasLocal: false },
    { series_id: '7500000000000000004', series_title: '黑塔：从超忆症开始成神第四季', updatedAt: 100, account: true, hasLocal: false },
    { series_id: '7500000000000000099', series_title: '独苗剧第二季', updatedAt: 400, account: true, hasLocal: false },
  ];
  const candidates = officialSeasonCandidates(cloudRows);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].ids, [
    '7500000000000000006',
    '7500000000000000005',
    '7500000000000000004',
  ]);

  const uncachedGrouped = groupHistory(applyOfficialSeasons(cloudRows, new Map()));
  assert.equal(uncachedGrouped.length, 4, 'same-title Hongguo rows must NOT collapse without official series data');

  const cache = {};
  const official = [
    { series_id: '7500000000000000004', series_title: '黑塔：从超忆症开始成神第四季', season: 4, playable: true },
    { series_id: '7500000000000000005', series_title: '黑塔：从超忆症开始成神第五季', season: 5, playable: true },
    { series_id: '7500000000000000006', series_title: '黑塔：从超忆症开始成神第六季', season: 6, playable: true },
  ];
  assert.equal(recordOfficialSeasons(cache, '7500000000000000006', official), true);
  assert.equal(recordOfficialSeasons(cache, '7500000000000000005', official), false, 'duplicate official list is a no-op');
  const index = indexOfficialSeasons(cache);
  const enriched = applyOfficialSeasons(cloudRows, index);
  assert.equal(enriched[0].family, 'hongguo-series:7500000000000000004');
  assert.equal(enriched[0].isLatestSeason, true);
  assert.equal(enriched[1].hasHigherSeason, true);
  assert.equal(enriched[2].hasHigherSeason, true);
  assert.equal(enriched[3].family, undefined);
  assert.deepEqual(
    groupHistory(enriched).map(items => items.map(item => item.series_id)),
    [['7500000000000000006', '7500000000000000005', '7500000000000000004'], ['7500000000000000099']],
  );
  assert.deepEqual(officialSeasonCandidates(enriched, { index }), []);

  // 季数不明的官方关联剧不得标记为待观看续作，重新计算为 false 时须显式清除旧标记
  const unknownSeasonCache = {};
  recordOfficialSeasons(unknownSeasonCache, '7500000000000000006', [
    { series_id: '7500000000000000006', series_title: '黑塔第六季', season: 6, playable: true },
    { series_id: '7500000000000000007', series_title: '黑塔番外篇', playable: true },
  ]);
  const withStaleFlag = [{ series_id: '7500000000000000006', series_title: '黑塔第六季', updatedAt: 500, hasPendingOfficialSequel: true }];
  const cleared = applyOfficialSeasons(withStaleFlag, indexOfficialSeasons(unknownSeasonCache));
  assert.equal(cleared[0].hasPendingOfficialSequel, false, 'unknown-season related series must not flag pending sequel and stale flag must clear');

  const nextSeasonCache = {};
  recordOfficialSeasons(nextSeasonCache, '7500000000000000006', [
    { series_id: '7500000000000000006', series_title: '黑塔第六季', season: 6, playable: true },
    { series_id: '7500000000000000008', series_title: '黑塔第七季', season: 7, playable: true },
    { series_id: '7500000000000000009', series_title: '黑塔第八季', season: 8, playable: false, upcoming: true },
  ]);
  const pendingChecked = applyOfficialSeasons(cleared, indexOfficialSeasons(nextSeasonCache));
  assert.equal(pendingChecked[0].hasPendingOfficialSequel, true, 'explicit higher playable official season flags pending sequel');
});
