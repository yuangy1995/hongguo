// Focused offline checks: bounded source searches and season lookup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const file = path.join(__dirname, '../src/native/series-search.js');
const first = { series_id: '1000001', series_title: '双子房客' };
const second = { series_id: '1000002', series_title: '双子房客第二季' };
const third = { series_id: '1000003', series_title: '双子房客第三季' };
const fourth = { series_id: '1000004', series_title: '双子房客第四季' };
const ok = results => ({ success: true, results });
let failures = 0;
async function check(name, fn) { if (process.argv[2] && !new RegExp(process.argv[2]).test(name)) return; try { await fn(); console.log('PASS ' + name); } catch (error) { failures++; console.error('FAIL ' + name + ': ' + error.message); } }
function searchModule() { assert.ok(fs.existsSync(file), 'bounded search module is missing'); return require(file); }
(async () => {
  await check('short titles supplement the first missing season with at most two extra queries', async () => {
    const calls = [];
    const result = await searchModule().searchSeries('双子房客', async kw => { calls.push(kw); return ok(kw === '双子房客' ? [first, second] : kw === '双子房客第三季' ? [third] : [third, fourth]); });
    assert.deepEqual(calls, ['双子房客', '双子房客第三季', '双子房客第3季']);
    assert.deepEqual(result.results.map(item => item.series_id), ['1000001', '1000002', '1000003', '1000004']);
    const unrelated = [];
    await searchModule().searchSeries('双子房客', async kw => { unrelated.push(kw); return ok([{ series_id: '1999999', series_title: '另一部剧' }]); });
    assert.deepEqual(unrelated, ['双子房客']);
  });
  await check('explicit season stays exact-first and falls back to the base once when absent', async () => {
    const calls = [];
    const result = await searchModule().searchSeries('双子房客第三季', async kw => { calls.push(kw); return ok(kw === '双子房客第三季' ? [second] : [first, third]); });
    assert.deepEqual(calls, ['双子房客第三季', '双子房客']);
    assert.equal(result.results[0].series_id, third.series_id);
    const exactCalls = [];
    await searchModule().searchSeries('双子房客第三季', async kw => { exactCalls.push(kw); return ok([second, third]); });
    assert.deepEqual(exactCalls, ['双子房客第三季']);
  });
  await check('supplement failure preserves initial results and reports a partial search', async () => {
    const result = await searchModule().searchSeries('双子房客', async kw => kw === '双子房客' ? ok([first, second]) : Promise.reject(new Error('offline')));
    assert.equal(result.success, true); assert.equal(result.partial, true);
    assert.deepEqual(result.results.map(item => item.series_id), ['1000001', '1000002']);
    assert.match(result.error, /补充搜索/);
  });
  await check('non-contiguous search seasons supplement the first missing season', async () => {
    const calls = [];
    const result = await searchModule().searchSeries('双子房客', async kw => {
      calls.push(kw); return ok(kw === '双子房客' ? [first, third] : [second]);
    });
    assert.deepEqual(calls, ['双子房客', '双子房客第二季', '双子房客第2季']);
    assert.ok(result.results.some(item => item.series_id === second.series_id));
  });
  await check('an expired total budget skips supplements but keeps the primary results', async () => {
    const calls = [];
    const result = await searchModule().searchSeries('双子房客', async kw => { calls.push(kw); return ok([first]); }, [], { deadline: Date.now() - 1 });
    assert.deepEqual(calls, ['双子房客']);
    assert.equal(result.success, true);
    assert.equal(result.partial, true);
    assert.match(result.error, /时间预算/);
  });
  await check('merged UI results rank exact and contained titles, dedupe within source and retain other sources', () => {
    const module = { exports: {} };
    const source = transformSync(fs.readFileSync(path.join(__dirname, '../src/components/searchRanking.mjs'), 'utf8'), { loader: 'js', format: 'cjs' }).code;
    vm.runInNewContext(source, { module, exports: module.exports, require: () => ({}) });
    assert.equal(typeof module.exports.rankSearchResults, 'function');
    const result = module.exports.rankSearchResults([
      { series_id: 'unrelated', series_title: '无关剧名', source: 'hongguo' },
      { ...third, source: 'hongguo' }, { ...first, source: 'hongguo' }, { ...first, source: 'hongguo' },
      { ...first, source: 'hema' },
    ], ' 双子 房客 ');
    assert.equal(result.length, 4);
    assert.deepEqual(JSON.parse(JSON.stringify(result.map(item => [item.series_id, item.source, item.relevance]))), [[first.series_id, 'hongguo', 0], [first.series_id, 'hema', 0], [third.series_id, 'hongguo', 1], ['unrelated', 'hongguo', 3]]);
  });
  await check('player season lookup combines earlier and later exact seasons across source pages', async () => {
    const calls = [];
    const { findSeriesSeasons } = searchModule();
    const result = await findSeriesSeasons(second, [first], async (keyword, options) => {
      calls.push([keyword, options.page, options.channel, options.cursor]);
      if (options.page === 2) return ok([third, { series_id: '1999999', series_title: '双子房客番外第四季' }]);
      if (keyword === '双子房客') return { ...ok([{ ...third, series_id: 'hema:3' }]), hasMore: true, channel: 'app', cursor: { offset: 20 } };
      return ok([fourth]);
    });
    assert.deepEqual(result.results.map(item => [item.season, item.series_id, item.registered]), [
      [1, first.series_id, true], [2, second.series_id, true], [3, third.series_id, false], [4, fourth.series_id, false],
    ]);
    assert.deepEqual(calls[1], ['双子房客', 2, 'app', { offset: 20 }]);
    const offline = await findSeriesSeasons(second, [first], async () => { throw new Error('offline'); });
    assert.equal(offline.partial, true);
    assert.deepEqual(offline.results.map(item => item.season), [1, 2]);
  });
  await check('Hongguo player recognizes numbered seasons with a trailing particle from either direction', async () => {
    const base = '我合成了全世界';
    const seasons = [`${base}第1季`, `${base}第2季`, `${base}啊第3季`]
      .map((series_title, i) => ({ series_id: String(1000010 + i), series_title }));
    const unrelated = [
      { series_id: '1000019', series_title: `${base}呀` },
      { series_id: '1000020', series_title: `${base}番外第4季` },
      { series_id: 'hema:21', series_title: `${base}啊第4季` },
    ];
    const { findSeriesSeasons } = searchModule();
    for (const current of seasons) {
      const queries = [];
      const result = await findSeriesSeasons(current, [], async keyword => {
        queries.push(keyword);
        return ok(keyword === base ? [...unrelated, ...seasons] : []);
      });
      assert.equal(queries[0], base);
      assert.deepEqual(result.results.map(item => item.series_id), seasons.map(item => item.series_id));
      assert.equal(result.partial, false);
    }
    const offline = await findSeriesSeasons(seasons[2], seasons.slice(0, 2), async () => { throw new Error('offline'); });
    assert.deepEqual(offline.results.map(item => item.season), [1, 2, 3]);
    assert.equal(offline.partial, true);
  });
  await check('season lookup retries the original title if a shorter query misses earlier seasons', async () => {
    const base = '都重生了，谁还装富二代啊';
    const query = base.normalize('NFKC');
    const current = { series_id: '1000033', series_title: `${base}第三季` };
    const earlier = { series_id: '1000031', series_title: base };
    const calls = [];
    const { findSeriesSeasons } = searchModule();
    const result = await findSeriesSeasons(current, [], async (keyword, options) => {
      calls.push([keyword, options.deadline]);
      return ok(keyword === query ? [earlier] : []);
    }, { deadline: Date.now() + 22000 });
    assert.equal(calls[0][0], query.slice(0, -1));
    assert.ok(calls.some(([keyword, deadline]) => keyword === query && deadline > calls[0][1]));
    assert.deepEqual(result.results.map(item => item.season), [1, 3]);
  });
  await check('real IPC supplements the selected source and exposes find-series-seasons', async () => {
    const mainPath = path.join(__dirname, '../main.js'), req = require('node:module').createRequire(mainPath);
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'hongguo-sequel-'));
    try {
      const app = new (require('node:events').EventEmitter)(), handlers = {}, calls = [];
      Object.assign(app, { getVersion: () => 'test', getPath: () => root, commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }) });
      const hemaSeries = [first, second, third].map((item, index) => ({ ...item, series_id: `hema:${index + 1}` }));
      const hema = { search: async kw => { calls.push(kw); return ok(kw === '双子房客' ? hemaSeries.slice(0, 2) : hemaSeries.slice(2)); } };
      const electron = { app, ipcMain: { handle: (name, fn) => handlers[name] = fn }, protocol: { registerSchemesAsPrivileged() {} } };
      const context = vm.createContext({ require: name => name === 'electron' ? electron : name === './src/native/hema' ? hema : name === './src/store' ? { getSettings: () => ({ root }) } : req(name), __dirname: path.dirname(mainPath), process: { ...process, env: {} }, Buffer, URL, Response, Request, Headers, AbortController, setTimeout, clearTimeout, console: { log() {}, warn() {}, error() {} } });
      vm.runInContext(fs.readFileSync(mainPath, 'utf8'), context, { filename: mainPath });
      require('./fixtures/trusted-ipc.cjs')(context, handlers);
      context.runSearchSniff = async () => { throw new Error('must not search Hongguo'); };
      const searched = await handlers['search-series']({}, '双子房客', { source: 'hema' });
      assert.equal(searched.success, true); assert.equal(searched.results.length, 3);
      assert.deepEqual(calls, ['双子房客', '双子房客第三季', '双子房客第3季']);
      context.fixture = hemaSeries;
      vm.runInContext('seriesRegistry = fixture', context);
      calls.length = 0;
      const local = await handlers['find-series-seasons']({}, 'hema:1', { localOnly: true });
      assert.deepEqual(local.results.map(item => item.series_id), ['hema:1', 'hema:2', 'hema:3']); assert.equal(calls.length, 0);
      const unsupported = await handlers['search-series']({}, '双子房客', { source: 'unknown' });
      assert.equal(unsupported.success, false); assert.equal(calls.length, 0);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  await check('seasonTitle strips separators before explicit seasons while keeping bare trailing digits fuzzy', () => {
    const { seasonTitle } = require('../src/native/watch-history');
    assert.deepEqual(seasonTitle('持械入宋：第一季'), { base: '持械入宋', season: 1, explicit: true });
    assert.deepEqual(seasonTitle('持械入宋：第十二季'), { base: '持械入宋', season: 12, explicit: true });
    assert.deepEqual(seasonTitle('少夫人来自东北'), { base: '少夫人来自东北', season: 1, explicit: false });
    assert.deepEqual(seasonTitle('少夫人来自东北2'), { base: '少夫人来自东北2', season: 1, explicit: false });
    assert.deepEqual(seasonTitle('重返1998'), { base: '重返1998', season: 1, explicit: false });
  });
  await check('searchSeries expands all seasons in order and keeps alternate producer versions grouped', async () => {
    const s1 = { series_id: '7671966197985856536', series_title: '持械入宋：第一季' };
    const s2 = { series_id: '7676706788724460568', series_title: '持械入宋：第二季' };
    const s11 = { series_id: '7704532495357725721', series_title: '持械入宋：第十一季' };
    const alt1 = { series_id: '7666404568275635224', series_title: '持械入宋' };
    const alt2 = { series_id: '7675687876633316377', series_title: '持械入宋第二季' };
    const searchCalls = [];
    const expandCalls = [];
    const expanded = await searchModule().searchSeries(
      '持械入宋：第十一季',
      async kw => { searchCalls.push(kw); return ok([s11, alt1]); },
      [],
      {
        expandSeasons: async id => {
          expandCalls.push(id);
          if (id === s11.series_id) return { success: true, results: [s2, s1] };
          if (id === alt1.series_id) return { success: true, results: [alt2] };
          return { success: true, results: [] };
        },
      }
    );
    assert.deepEqual(searchCalls, ['持械入宋：第十一季'], 'official season expansion skips redundant keyword retries');
    assert.deepEqual(expandCalls, [s11.series_id, alt1.series_id]);
    assert.deepEqual(expanded.results.map(item => item.series_id), [s1.series_id, s2.series_id, s11.series_id, alt1.series_id, alt2.series_id]);
    assert.equal(expanded.results[0].same_series, true);
    assert.equal(expanded.results[0].season_count, 3);
    assert.equal(expanded.results[0].series_group_relevance, 0);
  });
  await check('searchSeries orders numeric/Chinese-numeral families accurately and skips unrelated/self-only expansion', async () => {
    const r1 = { series_id: '7701000000000000001', series_title: '重返18' };
    const r2 = { series_id: '7701000000000000002', series_title: '重返18：第二季' };
    const numeric = await searchModule().searchSeries(
      '重返18',
      async () => ok([r2]),
      [],
      { expandSeasons: async () => ({ success: true, results: [r1] }) }
    );
    assert.deepEqual(numeric.results.map(item => item.series_id), [r1.series_id, r2.series_id]);

    const zh1 = { series_id: '7702000000000000001', series_title: '少夫人来自东北' };
    const zh2 = { series_id: '7702000000000000002', series_title: '少夫人来自东北二' };
    const zh3 = { series_id: '7702000000000000003', series_title: '少夫人来自东北三' };
    const zhExpanded = await searchModule().searchSeries(
      '少夫人来自东北',
      async () => ok([zh2]),
      [],
      { expandSeasons: async () => ({ success: true, results: [zh3, zh1] }) }
    );
    assert.deepEqual(zhExpanded.results.map(item => item.series_id), [zh1.series_id, zh2.series_id, zh3.series_id]);

    let unrelatedExpands = 0;
    await searchModule().searchSeries(
      '目标剧名',
      async () => ok([{ series_id: '7703000000000000001', series_title: '完全无关的剧' }]),
      [],
      { expandSeasons: async () => { unrelatedExpands++; return { success: true, results: [] }; } }
    );
    assert.equal(unrelatedExpands, 0, 'unrelated primary results must not trigger season expansion requests');

    const fallbackCalls = [];
    const selfOnly = await searchModule().searchSeries(
      '双子房客',
      async kw => { fallbackCalls.push(kw); return ok(kw === '双子房客' ? [first] : [second]); },
      [],
      { expandSeasons: async () => ({ success: true, results: [first] }) }
    );
    assert.deepEqual(fallbackCalls, ['双子房客', '双子房客第二季', '双子房客第2季'], 'self-only responses must not suppress keyword season fallback');
    assert.ok(selfOnly.results.some(item => item.series_id === second.series_id));
  });
  if (failures) process.exitCode = 1;
})();
