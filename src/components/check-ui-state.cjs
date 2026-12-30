// Run: node src/components/check-ui-state.cjs. No browser, network or media playback.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const episode = (n) => ({ vid: `vid${n}`, vid_index: n, status: 'missing' });
const detail = (id) => ({ series_id: id, series_title: id, total: 2, episodes: [episode(1), episode(2)] });
const ok = data => ({ success: true, data });
const memoryStorage = (entries = {}) => ({ memory: new Map(Object.entries(entries)), getItem(key) { return this.memory.get(key) ?? null; }, setItem(key, value) { this.memory.set(String(key), String(value)); }, removeItem(key) { this.memory.delete(key); } });

const transformed = new Map();
function compile(file) {
  if (transformed.has(file)) return transformed.get(file);
  const ext = path.extname(file);
  const code = transformSync(fs.readFileSync(file, 'utf8'), { loader: ext === '.mjs' || ext === '.js' ? 'js' : 'jsx', format: 'cjs', jsx: 'transform' }).code;
  transformed.set(file, code);
  return code;
}
async function mount(file, api, props = {}, storage = null, exportName = 'default', now) {
  const slots = [], effects = [], cleanups = [], cache = new Map();
  const timers = new Map();
  let timerId = 0;
  let cursor = 0, tree, Component, queued = false;
  const changed = (old, deps) => !old || deps.some((d, i) => !Object.is(d, old[i]));
  const requestRender = () => { queued = true; };
  const scheduleEffect = (fn, deps) => { const i = cursor++; if (changed(slots[i], deps)) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } };
  const react = {
    createElement: (type, props, ...children) => typeof type === 'function' && type.name === 'RollingNumber'
      ? `${props?.value ?? ''}${props?.suffix ?? ''}`
      : ({ type, props: props || {}, children: children.flat(Infinity) }),
    Fragment: 'fragment',
    useState: initial => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], value => {
        const next = typeof value === 'function' ? value(slots[i]) : value;
        if (Object.is(next, slots[i])) return;
        slots[i] = next;
        requestRender();
      }];
    },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial }; },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useCallback: (fn, deps) => react.useMemo(() => fn, deps),
    useEffect: scheduleEffect,
    useLayoutEffect: scheduleEffect,
    useId: () => { const i = cursor++; if (!(i in slots)) slots[i] = `r${i}`; return slots[i]; },
    useSyncExternalStore: (subscribe, getSnapshot) => {
      const i = cursor++;
      if (!slots[i]) slots[i] = true;
      if (!cleanups[i]) effects.push(() => { cleanups[i] = subscribe(() => requestRender()); });
      return getSnapshot();
    },
  };
  const localStorage = storage || memoryStorage();
  const fallback = () => Promise.resolve({});
  const window = new EventTarget();
  const document = { documentElement: { dataset: {} }, hidden: false, fullscreenElement: null, activeElement: null, body: {}, exitFullscreen: async () => {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, createElement: () => Object.assign(new EventTarget(), { style: {}, setAttribute() {}, appendChild() {} }) };
  Object.assign(window, {
    document, localStorage, navigator: { platform: 'Linux', userAgent: 'test' },
    electronAPI: new Proxy(api, { get: (obj, key) => (key in obj ? obj[key] : key === 'getMediaSources' ? undefined : typeof key === 'string' && key.startsWith('on') ? () => () => {} : fallback) }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    location: { href: 'http://localhost/' },
  });
  class ResizeObserver { observe() {} unobserve() {} disconnect() {} }
  const shared = { window, document, localStorage, navigator: window.navigator, console, crypto: require('node:crypto').webcrypto, Event, CustomEvent, URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, queueMicrotask, structuredClone, ResizeObserver, setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, delay }); return id; }, clearTimeout: id => timers.delete(id), setInterval: () => 1, clearInterval() {}, requestAnimationFrame: fn => { const id = ++timerId; timers.set(id, { fn, delay: 16 }); return id; }, cancelAnimationFrame: id => timers.delete(id) };
  if (now) shared.Date = class extends Date { static now() { return now(); } };
  const loadModule = (resolved) => {
    if (cache.has(resolved)) return cache.get(resolved).exports;
    const module = { exports: {} };
    cache.set(resolved, module);
    const localRequire = (spec) => {
      if (spec === 'react' || spec === 'react/jsx-runtime' || spec === 'react/jsx-dev-runtime') return react;
      if (spec === '../i18n' || spec === './i18n') return { t: require('../i18n/translator.mjs').formatMessage, useLanguage() {}, getLanguage: () => 'zh-CN' };
      if (spec === 'react-dom') return { createPortal: children => children };
      if (spec.endsWith('.css')) return {};
      if (spec.startsWith('.')) {
        const base = path.resolve(path.dirname(resolved), spec);
        const hit = [base, `${base}.js`, `${base}.jsx`, `${base}.mjs`, `${base}.cjs`, `${base}.json`].find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        if (!hit) throw new Error(`Cannot resolve ${spec} from ${resolved}`);
        return hit.endsWith('.json') ? JSON.parse(fs.readFileSync(hit, 'utf8')) : /\.(?:png|svg|jpg|webp)$/.test(hit) ? hit : loadModule(hit);
      }
      return require(spec);
    };
    const sandbox = vm.createContext({ ...shared, module, exports: module.exports, require: localRequire, __dirname: path.dirname(resolved), __filename: resolved });
    vm.runInContext(compile(resolved), sandbox, { filename: resolved });
    return module.exports;
  };
  const Loaded = loadModule(path.resolve(__dirname, `${file}.jsx`))[exportName];
  Component = (next) => Loaded(file === 'Player' ? { setEpisodesOpen() {}, ...next } : next);
  const render = () => {
    let guard = 0;
    do {
      queued = false;
      cursor = 0;
      tree = Component(props);
      effects.splice(0).forEach((fn) => fn());
      guard += 1;
    } while (queued && guard < 25);
    if (guard > 1) {
      cursor = 0;
      tree = Component(props);
      effects.splice(0).forEach((fn) => fn());
    }
    return tree;
  };
  const nodes = () => { const out = []; const walk = n => { if (!n || typeof n !== 'object') return; out.push(n); n.children?.forEach(walk); }; walk(tree); return out; };
  const text = n => typeof n === 'string' || typeof n === 'number' ? String(n) : n?.children?.map(text).join('') || '';
  const find = predicate => nodes().find(predicate);
  const button = label => find(n => n.type === 'button' && text(n).includes(label));
  const flush = async () => { for (let i = 0; i < 30; i++) { await Promise.resolve(); render(); } };
  render();
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await Promise.resolve();
    if (!queued) break;
    render();
  }
  const advanceTimers = (ms, exact = false) => { for (const [id, timer] of [...timers]) if (exact ? timer.delay === ms : timer.delay <= ms) { timers.delete(id); timer.fn(); } };
  return { render, flush, find, nodes, button, advanceTimers, timerDelays: () => [...timers.values()].map(timer => timer.delay), dispatchEvent: event => window.dispatchEvent(event), localStorage, setProps: next => { props = { ...props, ...next }; render(); }, text: () => text(tree), unmount: () => cleanups.forEach(fn => fn?.()) };
}

(async () => {
  let failures = 0;
  const test = async (name, fn) => { if (process.argv[2] && !new RegExp(process.argv[2]).test(name)) return; try { await fn(); console.log(`PASS ${name}`); } catch (e) { failures++; console.error(`FAIL ${name}: ${e.stack}`); } };
  await test('sidebar filters both menus, mounts an initial player and keeps settings accessible', async () => {
    const key = 'hongguo:hidden-sidebar-items:v1';
    const storage = memoryStorage({ [key]: JSON.stringify(['browse', 'new-dramas', 'immersive', 'download', 'settings']) });
    let layout;
    const ui = await mount('../App', {
      getWindowLayout: async () => 'landscape',
      onWindowLayoutChanged: handler => { layout = handler; },
    }, {}, storage);
    try {
      await ui.flush();
      assert.equal(ui.button('发现短剧'), undefined);
      assert.ok(ui.find(node => node.props.accountCheckpointRef && node.props.active));
      layout('portrait'); ui.render();
      const menu = ui.find(node => node.props.items && node.props.page === 'player');
      assert.equal(menu.props.items.some(item => item.id === 'browse'), false);
      assert.equal(menu.props.items.some(item => item.id === 'settings'), true);
      layout('landscape'); ui.render();
      ui.button('收起菜单').props.onClick(); ui.render();
      assert.ok(ui.button('展开菜单'));
      storage.setItem(key, JSON.stringify(['collapse', 'diagnostics']));
      ui.dispatchEvent(new Event('hongguo-sidebar-visibility-changed')); ui.render();
      assert.ok(ui.button('发现短剧'));
      assert.equal(ui.button('播放诊断'), undefined);
      assert.equal(storage.getItem('hongguo:sidebar-collapsed:v1'), '0');
      ui.button('设置').props.onClick(); ui.render();
      assert.ok(ui.find(node => node.props['data-page'] === 'settings' && !node.props.hidden));
    } finally { ui.unmount(); }
  });
  await test('playback diagnostics are read-only and software backend preferences stay local', async () => {
    let firewall = 0;
    const storage = memoryStorage({ 'hongguo.hevc.webcodecs': JSON.stringify({ status: 'bad' }) });
    const ui = await mount('DiagnosticsSettings', {
      diagnoseLocalPlay: async () => ({ success: true, overall: 'warn', summary: '检查结果',
        checks: [{ id: 'proxy', name: '代理', status: 'warn', detail: '未绕过', suggestion: '请检查代理', action: 'fix-loopback-proxy' }] }),
      openFirewallSettings: async () => { firewall++; return { success: true }; },
      fixLoopbackProxy: undefined,
    }, {}, storage);
    try {
      await ui.button('一键诊断').props.onClick(); ui.render();
      assert.ok(ui.text().includes('请检查代理'));
      assert.equal(ui.button('立即修复'), undefined);
      assert.equal(firewall, 0);
      await ui.button('防火墙设置').props.onClick();
      assert.equal(firewall, 1);
      ui.find(node => node.type === 'select').props.onChange({ target: { value: 'wasm' } }); ui.render();
      assert.equal(storage.getItem('hongguo.softBackend'), 'wasm');
      assert.ok(storage.getItem('hongguo.hevc.webcodecs'));
      ui.button('重置 HEVC 缓存').props.onClick();
      assert.equal(storage.getItem('hongguo.hevc.webcodecs'), null);
    } finally { ui.unmount(); }
    let fixed = 0;
    const fixUi = await mount('DiagnosticsSettings', {
      diagnoseLocalPlay: async () => ({ success: true, overall: 'warn', summary: '检查结果',
        checks: [{ id: 'proxy', name: '代理', status: 'warn', detail: '未绕过', suggestion: '请检查代理', action: 'fix-loopback-proxy' }] }),
      fixLoopbackProxy: async () => { fixed++; return { success: true, actions: ['已刷新应用网络代理会话'] }; },
    }, {}, storage);
    try {
      await fixUi.button('一键诊断').props.onClick(); fixUi.render();
      assert.ok(fixUi.button('立即修复'));
      await fixUi.button('立即修复').props.onClick(); fixUi.render();
      assert.equal(fixed, 1);
      assert.ok(fixUi.text().includes('已刷新应用网络代理会话'));
    } finally { fixUi.unmount(); }
  });
  await test('source order preserves SDK, opts into multi-node explicitly and rolls back failed saves', async () => {
    const saved = [];
    let fail = false;
    const ui = await mount('SourcePackSettings', {
      getSourcePackStatus: async () => ({ success: true }),
      getPlaybackSourceOrder: async () => ({ success: true, order: ['openhongguo', 'sdk', 'app', 'web'], availability: { sdk: false } }),
      setPlaybackSourceOrder: async value => {
        saved.push(value);
        return fail ? { success: false, error: '写入失败' } : { success: true, ...value };
      },
      testPlaybackSource: async id => ({ success: true, ok: id === 'app_race', quality: '1080P' }),
    });
    const toggle = label => ui.find(node => node.props.role === 'switch' && node.props['aria-label'].endsWith(label));
    const race = '官方 App 多节点竞速';
    try {
      await ui.flush();
      assert.ok(ui.text().includes('当前不可用'));
      assert.equal(toggle(race).props['aria-checked'], false);
      toggle(race).props.onClick(); await ui.flush();
      assert.deepEqual([...saved[0].order], ['openhongguo', 'sdk', 'app', 'web', 'app_race']);
      assert.deepEqual([...saved[0].disabled], []);
      const probe = () => ui.find(node => node.props['aria-label'] === `测试 ${race}`);
      await probe().props.onClick(); ui.render();
      assert.ok(probe().props.title.includes('1080P'));
      fail = true;
      toggle(race).props.onClick(); await ui.flush();
      assert.equal(toggle(race).props['aria-checked'], true);
      assert.ok(ui.text().includes('写入失败'));
      fail = false;
      ui.button('恢复默认').props.onClick(); await ui.flush();
      assert.deepEqual([...saved.at(-1).disabled], ['app_race']);
      toggle('官网公开片源').props.onClick(); await ui.flush();
      toggle('官方 App 动态策略').props.onClick(); await ui.flush();
      assert.equal(toggle('openhongguo 社区 SDK').props.disabled, true);
    } finally { ui.unmount(); }
  });
  await test('sidebar settings hide and restore the local calendar without exposing settings as a toggle', async () => {
    const ui = await mount('SidebarModulesSettings', {});
    try {
      const checkbox = label => ui.find(node => node.type === 'label' && node.children.some(child => child?.children?.includes(label)))?.children[0];
      assert.equal(checkbox('设置'), undefined);
      const history = () => checkbox('追剧与记录');
      assert.equal(history().props.checked, true);
      history().props.onChange(); ui.render();
      assert.equal(history().props.checked, false);
      assert.deepEqual(JSON.parse(ui.localStorage.getItem('hongguo:hidden-sidebar-items:v1')), ['history']);
      ui.button('恢复默认').props.onClick(); ui.render();
      assert.equal(history().props.checked, true);
    } finally { ui.unmount(); }
  });
  await test('builtin sources settings lock hongguo and persist toggles with failure recovery', async () => {
    let enabled = true, fail = false;
    const saved = [];
    const ui = await mount('BuiltinSources', {
      getMediaSources: async () => ({ success: true, sources: [{ id: 'hongguo', label: '红果' }, ...(enabled ? [{ id: 'xifan', label: '西饭' }] : []), { id: 'hema', label: '河马' }] }),
      setBuiltinSourceEnabled: async (id, value) => {
        saved.push([id, value]);
        if (fail) return { success: false, error: '磁盘空间不足' };
        enabled = value; ui.dispatchEvent(new Event('custom-sources-changed'));
        return { success: true };
      },
    });
    await ui.flush();
    const toggle = id => ui.find(n => n.props['aria-label'] === `${id}来源`);
    assert.equal(toggle('红果').props.checked, true);
    assert.equal(toggle('红果').props.disabled, true);
    await toggle('西饭').props.onChange({ target: { checked: false } }); await ui.flush();
    assert.deepEqual(saved, [['xifan', false]]);
    assert.equal(toggle('西饭').props.checked, false);
    assert.equal(toggle('河马').props.checked, true);
    fail = true;
    await toggle('西饭').props.onChange({ target: { checked: true } }); await ui.flush();
    assert.equal(toggle('西饭').props.checked, false);
    assert.ok(ui.text().includes('磁盘空间不足'));
    ui.unmount();
  });
  await test('builtin source changes invalidate global search and catalogs including late responses', async () => {
    for (const component of ['SearchPanel', 'Browse', 'RandomDrama']) {
      let enabled = true;
      const calls = [], late = deferred();
      const ui = await mount(component, {
        getMediaSources: async () => ({ success: true, sources: [{ id: 'hongguo', label: '红果' }, ...(enabled ? [{ id: 'xifan', label: '西饭' }] : [])] }),
        getSeriesList: async () => [], browseCategories: async () => [],
        browseList: async request => { calls.push(request.source); return request.source === 'xifan' ? late.promise : { success: true, results: [] }; },
        searchSeries: async (kw, request) => { calls.push(request.source); return request.source === 'xifan' ? late.promise : { success: true, results: [] }; },
      }, { active: true });
      await ui.flush();
      const source = ui.find(n => n.type === 'select' && n.children.some(c => c?.type === 'option' && c.props.value === 'xifan'));
      source.props.onChange({ target: { value: 'xifan' } }); await ui.flush();
      if (component === 'SearchPanel') {
        ui.find(n => n.type === 'input' && n.props.type === 'text').props.onChange({ target: { value: '测试短剧' } }); ui.render();
        ui.button('搜索').props.onClick(); await ui.flush();
      }
      enabled = false;
      ui.dispatchEvent(new Event('custom-sources-changed')); await ui.flush();
      assert.equal(ui.find(n => n.type === 'option' && n.props.value === 'xifan'), undefined, component);
      late.resolve({ success: true, results: [{ series_id: 'xifan:drama:1', series_title: '已关闭来源的迟到片单' }] }); await ui.flush();
      assert.ok(!ui.text().includes('已关闭来源的迟到片单'), component);
      if (component === 'SearchPanel') {
        calls.length = 0; ui.button('搜索').props.onClick(); await ui.flush();
        assert.deepEqual(calls, ['hongguo']);
      } else assert.equal(calls.at(-1), 'hongguo', component);
      ui.unmount();
    }
  });
  await test('catalog integration page failure keeps actual page and retries without skipping', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    for (const action of ['重试', '下一页']) {
      let failSecond = true;
      const requests = [];
      const h = fixture(call => {
        if (call.body.offset === 15 && failSecond) { failSecond = false; throw Object.assign(new Error('fixture'), { code: 'ECONNRESET' }); }
        const p = categoryPayload('7000001', call.body.offset + 15);
        p.data.video_data[0].title = `游标${call.body.offset}片单`; return p;
      });
      const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: request => {
        requests.push({ ...request });
        return h.browse(request);
      } });
      await ui.flush();
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('加载失败'), ui.text().slice(-500));
      assert.ok(ui.text().includes('第 1 页'), 'failed page must not relabel the old cards');
      assert.ok(ui.text().includes('游标0片单'));
      const beforeRetry = requests.length;
      ui.button(action).props.onClick(); await ui.flush();
      assert.equal(requests.length, beforeRetry + 1);
      assert.equal(requests.at(-1).page, 2, `${action} must retry the failed page`);
      assert.equal(requests.at(-1).forceRefresh, false, `${action} must reuse the valid App cursor`);
      assert.ok(ui.text().includes('第 2 页')); assert.ok(ui.text().includes('游标15片单'));
      assert.equal(h.calls.at(-1).body.offset, 15, 'retry must use the failed cursor, not skip to page 3');
      ui.unmount();
    }

    const webRequests = [];
    let failWebPage = true;
    const web = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: request => {
      webRequests.push({ ...request });
      if (request.page === 2 && failWebPage) {
        failWebPage = false;
        return { success: false, error: '官网第二页失败' };
      }
      return { success: true, results: [{ series_id: '7000001', series_title: request.page === 2 ? '官网第二页已恢复' : `官网第${request.page}页` }], totalPages: 3 };
    } }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await web.flush();
    web.find(n => n.props['aria-label'] === '下一页').props.onClick(); await web.flush();
    assert.ok(web.text().includes('官网第二页失败'));
    web.button('重试').props.onClick(); await web.flush();
    assert.equal(webRequests.at(-1).page, 2, 'web retry must keep the failed page');
    assert.equal(webRequests.at(-1).forceRefresh, true, 'web retry must bypass a cached failed page');
    assert.ok(web.text().includes('官网第二页已恢复'));
    web.unmount();
  });
  await test('catalog integration expired cursor keeps actual page and offers bounded first-page recovery', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    for (const action of ['重试', '刷新片单']) {
      const h = fixture(call => categoryPayload('7000001', call.body.offset + 15));
      const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: h.browse }); await ui.flush();
      ui.button('下一页').props.onClick(); await ui.flush(); h.advance(120001);
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('第 2 页')); assert.ok(ui.text().includes('刷新片单'));
      assert.equal(ui.button('下一页').props.disabled, true); assert.equal(ui.button('上一页').props.disabled, true);
      const requests = h.calls.length;
      ui.button(action).props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('第 1 页')); assert.ok(!ui.text().includes('加载失败'));
      assert.equal(h.calls.length, requests + 1, `${action} recovery must fetch only page 1`);
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('第 2 页')); ui.unmount();
    }
  });
  await test('catalog integration cancelled or timed-out next page stays retryable and ignores late cards', async () => {
    for (const stop of ['cancel', 'timeout']) {
      const late = deferred(), pages = []; let pending = true;
      const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: request => {
        pages.push(request.page);
        if (request.page === 2 && pending) { pending = false; return late.promise; }
        return Promise.resolve({ success: true, results: [{ series_id: '7000001', series_title: `有效片单${request.page}` }], hasMore: true });
      } }); await ui.flush(); pages.length = 0;
      ui.button('下一页').props.onClick(); await ui.flush();
      if (stop === 'cancel') ui.button('取消加载').props.onClick(); else ui.advanceTimers(25000);
      await ui.flush(); assert.ok(ui.text().includes('第 1 页')); assert.ok(ui.text().includes(stop === 'cancel' ? '已取消' : '加载超时'));
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.deepEqual(pages, [2, 2]); assert.ok(ui.text().includes('第 2 页')); assert.ok(ui.text().includes('有效片单2'));
      late.resolve({ success: true, results: [{ series_id: '7000002', series_title: '过期响应' }], hasMore: true }); await ui.flush();
      assert.ok(!ui.text().includes('过期响应')); ui.unmount();
    }
  });
  await test('catalog integration feed refresh preserves inactive Browse third page', async () => {
    const { fixture, categoryPayload, rankPayload } = require('../../scripts/check-app-catalog.cjs');
    const h = fixture(call => {
      if (call.body) return categoryPayload();
      const offset = Number(call.values.offset || 0), p = rankPayload('hot-drama'); p.data.next_offset = offset + 20;
      p.data.cell_view.cell_data[0].video_data.title = `游标${offset}榜单`; return p;
    });
    const browse = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, { slug: 'hot-drama', label: '热播总榜' }], browseList: h.browse }); await browse.flush();
    browse.button('热播总榜').props.onClick(); await browse.flush();
    for (let i = 0; i < 2; i++) { browse.button('下一页').props.onClick(); await browse.flush(); }
    browse.setProps({ active: false }); await browse.flush();
    await h.browse({ source: 'hongguo', category: 'hot-drama', page: 1, forceRefresh: true, catalogChannel: 'app' });
    browse.setProps({ active: true }); await browse.flush();
    assert.ok(!browse.text().includes('加载失败'), 'another consumer must not invalidate Browse pagination');
    assert.ok(browse.text().includes('第 3 页')); assert.ok(browse.text().includes('游标40榜单'));
    browse.button('下一页').props.onClick(); await browse.flush();
    assert.ok(browse.text().includes('第 4 页')); assert.ok(browse.text().includes('游标60榜单')); browse.unmount();
  });
  await test('catalog integration failed forced refresh blocks stale cursor navigation until retry', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    let failRefresh = false;
    const h = fixture(call => {
      if (failRefresh) { failRefresh = false; throw Object.assign(new Error('fixture'), { code: 'ECONNRESET' }); }
      return categoryPayload('7000001', call.body.offset + 15);
    });
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: h.browse }); await ui.flush();
    ui.button('下一页').props.onClick(); await ui.flush(); failRefresh = true;
    ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 2 页'), 'failed refresh must retain the old cards actual page');
    assert.equal(ui.button('下一页').props.disabled, true, 'the old session was discarded before transport failed');
    assert.equal(ui.button('上一页').props.disabled, true);
    ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 1 页')); assert.ok(!ui.button('下一页').props.disabled);
    ui.button('下一页').props.onClick(); await ui.flush(); assert.ok(ui.text().includes('第 2 页')); ui.unmount();
  });
  for (const scenario of ['new-genre', 'expired-back']) await test(`catalog integration first-page failure isolates old pagination: ${scenario}`, async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    const requests = []; let failNext = false;
    const h = fixture(call => {
      if (failNext) { failNext = false; throw Object.assign(new Error('fixture'), { code: 'ECONNRESET' }); }
      const p = categoryPayload('7000001', call.body.offset + 15);
      p.data.video_data[0].title = `${call.body.select_items.category_dim_theme[0] || '全部'}游标${call.body.offset}`; return p;
    });
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: options => {
      requests.push(options); return h.browse(options);
    } }); await ui.flush();
    const oldPage = scenario === 'new-genre' ? 3 : 2;
    for (let i = 1; i < oldPage; i++) { ui.button('下一页').props.onClick(); await ui.flush(); }
    failNext = true;
    if (scenario === 'new-genre') ui.button('悬疑').props.onClick();
    else { h.advance(120001); ui.button('上一页').props.onClick(); }
    await ui.flush();
    assert.equal(requests.at(-1).page, 1); assert.ok(/加载失败|刷新失败/.test(ui.text()), ui.text().slice(-600));
    assert.ok(ui.text().includes(`第 ${oldPage} 页`));
    assert.equal(ui.button('下一页').props.disabled, true, 'failed first page cannot use the retained cards cursor chain');
    assert.equal(ui.button('上一页').props.disabled, true);
    const beforeRetry = requests.length;
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(requests.length, beforeRetry, 'stale pager must not dispatch another query');
    ui.button('重试').props.onClick(); await ui.flush();
    assert.equal(requests.at(-1).page, 1); assert.equal(requests.length, beforeRetry + 1);
    assert.equal(requests.at(-1).genre, scenario === 'new-genre' ? 'cate_165' : '');
    assert.ok(ui.text().includes('第 1 页')); assert.ok(!ui.text().includes('加载失败'));
    ui.button('下一页').props.onClick(); await ui.flush(); assert.ok(ui.text().includes('第 2 页')); ui.unmount();
  });
  await test('catalog integration web genre failure blocks old numbered pages and retries the new first page', async () => {
    const requests = []; let failNext = false;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
      requests.push(request);
      if (failNext) { failNext = false; return { success: false, error: 'fixture network failure' }; }
      return { success: true, results: [{ series_id: '7000001', series_title: `${request.genre || '全部'}第${request.page}页` }], totalPages: 5, genres: [{ slug: 'suspense', label: '悬疑' }] };
    } }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' })); await ui.flush();
    const next = () => ui.find(n => n.props['aria-label'] === '下一页');
    for (let i = 0; i < 2; i++) { next().props.onClick(); await ui.flush(); }
    failNext = true; ui.button('悬疑').props.onClick(); await ui.flush();
    assert.equal(next().props.disabled, true, 'old numbered pages belong to the previous genre');
    assert.ok(ui.nodes().filter(n => n.type === 'button' && n.props.className?.startsWith('pager-item')).every(n => n.props.disabled));
    ui.button('重试').props.onClick(); await ui.flush();
    assert.equal(requests.at(-1).genre, 'suspense'); assert.equal(requests.at(-1).page, 1);
    next().props.onClick(); await ui.flush(); assert.equal(requests.at(-1).page, 2); ui.unmount();
  });
  await test('catalog integration hema and xifan keep hasMore pagination without totalPages', async () => {
    for (const source of ['hema', 'xifan']) {
      const calls = [];
      const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
        calls.push(request);
        return { success: true, results: [{ series_id: '7000001', series_title: `${request.source}第${request.page}页` }], hasMore: request.page === 1, totalPages: 0 };
      } }); await ui.flush();
      ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: source } }); await ui.flush();
      ui.button('下一页').props.onClick(); await ui.flush();
      assert.equal(calls.at(-1).page, 2); assert.equal(calls.at(-1).source, source);
      assert.ok(ui.text().includes('第 2 页')); assert.equal(ui.button('下一页').props.disabled, true);
      ui.button('上一页').props.onClick(); await ui.flush(); assert.ok(ui.text().includes('第 1 页')); ui.unmount();
    }
  });
  await test('browse integrates RandomDrama tab and cleanly returns to catalog', async () => {
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, { slug: 'hot-drama', label: '热播总榜' }],
      browseList: async request => ({
        success: true,
        results: [{ series_id: '7000001', series_title: `${request.category || 'real-drama'}测试剧` }],
        total: 1, totalPages: 1,
      }),
    });
    try {
      await ui.flush();
      assert.ok(ui.button('摇一摇'), 'Browse must expose the RandomDrama tab');
      ui.button('摇一摇').props.onClick(); await ui.flush();
      assert.ok(ui.find(n => n.type?.name === 'RandomDrama'), 'clicking 摇一摇 mounts RandomDrama inside Browse');
      assert.equal(ui.find(n => n.props['aria-label'] === '红果目录线路'), undefined, 'catalog channel selector hides in random mode');
      ui.button('真人剧').props.onClick(); await ui.flush();
      assert.equal(ui.find(n => n.type?.name === 'RandomDrama'), undefined, 'clicking a category exits random mode');
      assert.ok(ui.text().includes('real-drama测试剧'));
    } finally { ui.unmount(); }
  });
  await test('browse integrates NewDramas mode tab and NewDramas reservation rows support series season lookup', async () => {
    const browseUi = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }],
      browseList: async () => ({
        success: true,
        results: [{ series_id: '7000001', series_title: '测试片单剧' }],
        total: 1, totalPages: 1,
      }),
    });
    try {
      await browseUi.flush();
      assert.ok(browseUi.button('新剧查询'), 'Browse must expose 新剧查询 mode tab');
      browseUi.button('新剧查询').props.onClick(); await browseUi.flush();
      const ndNode = browseUi.find(n => n.type?.name === 'NewDramas');
      assert.ok(ndNode && ndNode.props.embedded === true && ndNode.props.topTabs, 'clicking 新剧查询 must mount embedded NewDramas with unified topTabs');
      const catalogTab = ndNode.props.topTabs.children.find(n => n?.type === 'button' && n.children?.some(c => c?.children?.includes('片单')));
      assert.ok(catalogTab, 'topTabs passed to NewDramas must preserve 片单 tab');
      catalogTab.props.onClick(); await browseUi.flush();
      assert.equal(browseUi.find(n => n.type?.name === 'NewDramas'), undefined, 'clicking 片单 returns to catalog');
    } finally { browseUi.unmount(); }

    const s1 = '7500000000000000201', s2 = '7500000000000000202', s3 = '7500000000000000203';
    const lookups = [], played = [], reserveCalls = [];
    const ndUi = await mount('NewDramas', {
      getNewDramaRecommendations: async () => ({ success: true, items: [], hasMore: false }),
      getNewDramaReservations: async () => ({
        success: true,
        items: [{ series_id: s2, series_title: '测试系列第二季', upcoming: true, rank: 1, publish_time_text: '1月20日上线' }],
        hasMore: false,
      }),
      findSeriesSeasons: async (id, options) => {
        lookups.push([id, options]);
        return {
          official: true,
          results: [
            { series_id: s1, series_title: '测试系列第一季', playable: true },
            { series_id: s2, series_title: '测试系列第二季', playable: false, upcoming: true, reservationId: s2 },
            { series_id: s3, series_title: '测试系列第三季', playable: false, upcoming: true, reservationId: s3 },
          ],
        };
      },
      playSeries: async payload => { played.push(payload); return { success: true }; },
    }, {
      embedded: true,
      accountLibrary: {
        signedIn: true,
        lists: { reservation: { loaded: true, items: [] }, pendingReservations: { loaded: true, items: [] } },
        watch: () => () => {},
        change: async action => { reserveCalls.push(action); return { success: true }; },
      },
    });
    try {
      await ndUi.flush();
      ndUi.button('新剧预约').props.onClick(); await ndUi.flush();
      const seriesBtn = ndUi.button('系列剧');
      assert.ok(seriesBtn, 'NewDramas reservation row must expose 系列剧 trigger');
      await seriesBtn.props.onClick(); await ndUi.flush();
      assert.equal(lookups.length, 1);
      assert.equal(lookups[0][0], s2);
      assert.equal(lookups[0][1]?.upcoming, true);
      const firstSeasonBtn = ndUi.button('测试系列第一季');
      assert.ok(firstSeasonBtn, 'seasons popover must list playable earlier season');
      await firstSeasonBtn.props.onClick({ currentTarget: { closest: () => null } }); await ndUi.flush();
      assert.equal(played[0]?.seriesId, s1);
      const popoverReserveBtns = ndUi.nodes().filter(n => n.type === 'button' && String(n.props?.className || '').includes('player-season-reservation'));
      assert.equal(popoverReserveBtns.length, 2);
      await popoverReserveBtns[1].props.onClick(); await ndUi.flush();
      assert.equal(reserveCalls[0]?.item?.reservationId, s3);
      assert.equal(reserveCalls[0]?.value, true);
    } finally { ndUi.unmount(); }

    const readTabLabels = (node) => (node?.props?.topTabs?.children || [])
      .filter(child => child?.type === 'button')
      .map(child => child.children?.map(c => typeof c === 'string' ? c : (c?.children?.join?.('') || '')).join(''));

    const libSignedIn = await mount('LibraryPage', {}, {
      accountLibrary: { signedIn: true, lists: { reservation: { loaded: true, items: [] } }, watch: () => () => {} },
    });
    try {
      await libSignedIn.flush();
      const whNode = libSignedIn.find(n => n.type?.name === 'WatchHistory');
      assert.deepEqual(readTabLabels(whNode), ['观看记录', '收藏', '点赞', '预约'], 'LibraryPage signed-in tabs must omit 已浏览');
      const resTabBtn = whNode.props.topTabs.children.find(n => n?.type === 'button' && n.children?.some(c => c?.children?.includes('预约')));
      resTabBtn.props.onClick(); await libSignedIn.flush();
      const rcNode = libSignedIn.find(n => n.type?.name === 'ReleaseCalendar');
      assert.ok(rcNode && rcNode.props.viewOverride === 'reservation');
    } finally { libSignedIn.unmount(); }

    const libSignedOut = await mount('LibraryPage', {}, { accountLibrary: { signedIn: false } });
    try {
      await libSignedOut.flush();
      const whNode = libSignedOut.find(n => n.type?.name === 'WatchHistory');
      assert.deepEqual(readTabLabels(whNode), ['观看记录', '本机收藏'], 'LibraryPage signed-out tabs must omit 已浏览');
    } finally { libSignedOut.unmount(); }

    const embeddedRes = await mount('ReleaseCalendar', {}, {
      embedded: true,
      viewOverride: 'reservation',
      accountLibrary: { signedIn: true, lists: { reservation: { loaded: true, items: [] } }, watch: () => () => {} },
    });
    try {
      await embeddedRes.flush();
      assert.ok(embeddedRes.button('已上线'));
      assert.ok(embeddedRes.button('待上线'));
      assert.equal(embeddedRes.button('预约新剧'), undefined, 'embedded reservation view must omit duplicate 预约新剧 tab');
    } finally { embeddedRes.unmount(); }
  });
  await test('browse categories: empty refresh preserves cached cards and pagination', async () => {
    let empty = false, realCalls = 0;
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, { slug: 'comic', label: '漫画' }],
      browseList: async request => {
        if (request.category === 'comic') return { success: true, results: [], unsupported: true, emptyMessage: '这里是图文漫画' };
        realCalls++;
        return empty ? { success: true, results: [] } : { success: true,
          results: [{ series_id: '1000001', series_title: '已加载片单' }], total: 48, totalPages: 2,
          genres: [{ slug: 'romance', label: '爱情' }] };
      },
    }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    const cards = () => ui.nodes().filter(n => n.props.className === 'browse-card');
    try {
      await ui.flush();
      assert.equal(cards().length, 1);
      empty = true;
      await ui.button('刷新片单').props.onClick(); await ui.flush();
      assert.equal(cards().length, 1, 'empty refresh must not erase the last good discovery list');
      assert.ok(ui.text().includes('仍显示上次片单'));
      assert.equal(ui.find(n => n.props.className === 'browse-error-state'), undefined, 'cached cards must not be pushed below a full empty-state error');
      assert.ok(ui.text().includes('共 48 部'), 'total must remain from the cached list');
      assert.ok(ui.button('爱情'), 'genres must remain from the cached list');
      assert.ok(ui.nodes().some(n => n.type === 'button' && n.children.includes(2)), 'pagination must remain available');
      const callsAfterRefresh = realCalls;
      ui.button('漫画').props.onClick(); await ui.flush();
      assert.equal(cards().length, 0, 'unsupported categories must not borrow another category cache');
      assert.ok(ui.text().includes('这里是图文漫画'));
      ui.button('真人剧').props.onClick(); await ui.flush();
      assert.equal(cards().length, 1, 'returning must restore the retained cache');
      assert.equal(realCalls, callsAfterRefresh + 1, 'returning tries a new batch while retaining the last successful cards');
    } finally { ui.unmount(); }
  });
  await test('expired account QR clears the waiting message and can be requested again', async () => {
    let starts = 0;
    const polled = [];
    const ui = await mount('AccountManagement', {
      startAccountLogin: async () => ({ success: true, loginId: String(++starts), image: 'test-qr', expiresIn: 180 }),
      pollAccountLogin: async id => {
        polled.push(id);
        return { success: true, status: polled.length === 2 ? 'expired' : 'pending' };
      },
    }, { loginDialog: false });
    await ui.flush();
    await ui.button('获取登录二维码').props.onClick(); await ui.flush();
    ui.advanceTimers(1000); await ui.flush();
    assert.match(ui.text(), /等待手机确认扫码登录/);
    ui.advanceTimers(1000); await ui.flush();
    assert.match(ui.text(), /二维码已过期，请重新获取/);
    assert.doesNotMatch(ui.text(), /等待手机确认扫码登录/);
    assert.equal(ui.find(node => node.type === 'img'), undefined);
    ui.advanceTimers(1000); await ui.flush();
    assert.deepEqual(polled, ['1', '1']);
    await ui.button('获取登录二维码').props.onClick(); await ui.flush();
    assert.doesNotMatch(ui.text(), /二维码已过期/);
    ui.advanceTimers(1000); await ui.flush();
    assert.deepEqual(polled, ['1', '1', '2']);
    assert.match(ui.text(), /等待手机确认扫码登录/);
    ui.unmount();
  });
  await test('account footer opens the sign-in dialog, reflects expired and signed-in states, and saves before logout', async () => {
    let listener, status = { signedIn: false };
    const order = [];
    const ui = await mount('AccountManagement', {
      getAccountStatus: async () => status,
      onAccountUpdated: cb => { listener = cb; return () => {}; },
      logoutAccount: async () => { order.push('logout'); return { success: true, signedIn: false, syncIncomplete: true }; },
    }, { onCheckpoint: async () => { order.push('save'); } }, null, 'AccountSidebar');
    await ui.flush();
    assert.match(ui.text(), /未登录/);
    ui.button('登录').props.onClick(); await ui.flush();
    assert.ok(ui.find(node => node.type === 'dialog'));
    status = { expired: true, signedIn: false }; listener(status); await ui.flush();
    assert.match(ui.text(), /登录已失效，请重新登录/);
    status = { signedIn: true, account: { nickname: '测试账号' } }; listener(status); await ui.flush();
    assert.equal(ui.find(node => node.type === 'dialog'), undefined);
    await ui.button('退出账号').props.onClick(); await ui.flush();
    assert.deepEqual(order, ['save', 'logout']);
    assert.match(ui.text(), /部分进度未同步，已保留本机记录/);
    ui.unmount();
  });
  await test('account login dialog requests a QR automatically and cancels if closed before it arrives', async () => {
    const deferredQr = deferred();
    let starts = 0, cancels = 0;
    const ui = await mount('AccountManagement', {
      startAccountLogin: () => { starts++; return deferredQr.promise; },
      cancelAccountLogin: async () => { cancels++; return { success: true }; },
    }, { loginDialog: true });
    ui.advanceTimers(0, true);
    assert.equal(starts, 1);
    ui.unmount();
    assert.equal(cancels, 1);
    deferredQr.resolve({ success: true, loginId: 'closed', image: 'fixture' });
  });
  await test('account login dialog counts down from the server deadline and refreshes without an expiry warning', async () => {
    let clock = 100000, starts = 0;
    const ui = await mount('AccountManagement', {
      startAccountLogin: async () => ({ success: true, loginId: String(++starts), image: `fixture-${starts}`, expiresIn: 180, expiresAt: clock + 30000 }),
      pollAccountLogin: async () => ({ success: true, status: 'pending' }),
      cancelAccountLogin: async () => ({ success: true }),
    }, { loginDialog: true }, null, 'default', () => clock);
    ui.advanceTimers(0, true); await ui.flush();
    assert.match(ui.text(), /有效期剩余 30 秒/);
    for (const remaining of [29, 28]) {
      clock += 1000;
      ui.advanceTimers(1000); await ui.flush();
      assert.match(ui.text(), new RegExp(`有效期剩余 ${remaining} 秒`));
    }
    clock += 28000;
    ui.advanceTimers(28000); await ui.flush();
    assert.equal(starts, 2);
    assert.equal(ui.find(node => node.type === 'img').props.src, 'fixture-2');
    assert.match(ui.text(), /有效期剩余 30 秒/);
    assert.equal(ui.find(node => node.props.role === 'alert'), undefined);
    await ui.button('取消扫码').props.onClick(); await ui.flush();
    clock += 30000;
    ui.advanceTimers(30000); await ui.flush();
    assert.equal(starts, 2, 'Cancel must stop automatic replacements');
    ui.unmount();
  });
  await test('account login dialog refreshes early server expiry and offers retry if the request fails', async () => {
    let starts = 0;
    const ui = await mount('AccountManagement', {
      startAccountLogin: async () => ++starts === 2 ? { success: false, error: '二维码获取失败，请重试' }
        : { success: true, loginId: String(starts), image: `fixture-${starts}`, expiresIn: 30 },
      pollAccountLogin: async id => ({ success: true, status: id === '1' ? 'expired' : 'pending' }),
    }, { loginDialog: true });
    ui.advanceTimers(0, true); await ui.flush();
    ui.advanceTimers(1000); await ui.flush();
    assert.equal(starts, 2);
    assert.match(ui.text(), /二维码获取失败，请重试/);
    assert.doesNotMatch(ui.text(), /二维码已过期/);
    await ui.button('获取登录二维码').props.onClick(); await ui.flush();
    assert.equal(ui.find(node => node.type === 'img').props.src, 'fixture-3');
    ui.unmount();
  });
  await test('account login dialog lets an in-flight confirmation finish when the countdown ends', async () => {
    let clock = 100000, starts = 0;
    const confirmation = deferred();
    const ui = await mount('AccountManagement', {
      startAccountLogin: async () => ({ success: true, loginId: String(++starts), image: 'fixture', expiresIn: 2 }),
      pollAccountLogin: () => confirmation.promise,
    }, { loginDialog: true }, null, 'default', () => clock);
    ui.advanceTimers(0, true); await ui.flush();
    clock += 1000;
    ui.advanceTimers(1000); await ui.flush();
    clock += 1000;
    ui.advanceTimers(1000); await ui.flush();
    assert.equal(ui.find(node => node.type === 'img'), undefined);
    assert.equal(starts, 1);
    confirmation.resolve({ success: true, status: 'signed-in', account: { nickname: '测试账号' } });
    await ui.flush();
    assert.match(ui.text(), /登录成功/);
    assert.equal(starts, 1);
    ui.unmount();
  });
  await test('entering watch history syncs immediately, manual refresh still works and cloud-only rows resume directly', async () => {
    const opened = [], refreshes = [];
    let syncs = 0;
    const storage = memoryStorage();
    const api = {
      syncAccountProgress: async () => { syncs++; return { success: true }; },
      getAccountHistory: async options => { refreshes.push(options.refresh); return { success: true, signedIn: true }; },
      getWatchHistory: async () => ({ success: true, accountSignedIn: true, results: [
        { series_id: '1000001', series_title: '手机断点', updatedAt: 900, vid_index: 2, currentTime: 51, total: 20, account: true, hasLocal: false },
        { series_id: '1000002', series_title: '电脑断点', updatedAt: 800, vid_index: 3, currentTime: 28, total: 20 },
      ] }),
      playAccountHistory: async (id, options) => { opened.push([id, options.merged]); return { success: true }; },
      acknowledgeWatchUpdates: async () => assert.fail('cloud-only rows cannot acknowledge local updates'),
    };
    const history = await mount('WatchHistory', api, {}, storage);
    await history.flush();
    assert.equal(syncs, 1);
    history.setProps({ active: false });
    history.setProps({ active: true }); await history.flush();
    assert.equal(syncs, 2);
    assert.match(history.text(), /共 2 条观看记录/);
    assert.equal(history.find(node => node.props.className === 'history-list').props['data-view'], 'cards');
    history.button('列表').props.onClick();
    await history.flush();
    assert.equal(history.find(node => node.props.className === 'history-list').props['data-view'], 'list');
    await history.button('同步账号记录').props.onClick();
    assert.deepEqual(refreshes, [true]);
    await history.find(node => node.props['aria-label']?.includes('继续观看 手机断点')).props.onClick();
    assert.deepEqual(opened, [['1000001', true]]);
    history.unmount();
    const signedOut = await mount('WatchHistory', { ...api, getWatchHistory: async () => ({ success: true, accountSignedIn: false, results: [] }) }, {}, storage);
    await signedOut.flush();
    assert.equal(signedOut.button('同步账号记录'), undefined);
    signedOut.unmount();
  });
  await test('the season picker keeps found seasons while retrying a partial result', async () => {
    const seasons = [1, 2, 3].map(season => ({ season, series_id: String(season), series_title: `测试剧第${season}季` }));
    const slow = deferred();
    let round = 0;
    const ui = await mount('SeasonPicker', { findSeriesSeasons: async (id, options) => {
      const current = seasons.find(item => item.series_id === id);
      if (options?.localOnly) return { results: [current] };
      if (round++ === 0) return { results: seasons, partial: true };
      return slow.promise;
    } }, { seriesId: '3', active: true, seriesList: [] });
    const counts = () => ui.nodes().filter(node => node.type === 'strong').length;
    await ui.flush();
    assert.equal(counts(), 3);
    ui.setProps({ seriesId: '2' });
    await ui.flush();
    assert.equal(counts(), 3);
    assert.match(ui.text(), /正在查找各季/);
    slow.resolve({ results: [seasons[1]], partial: true });
    await ui.flush();
    assert.equal(counts(), 3);
    assert.match(ui.text(), /部分查询未完成/);
    ui.unmount();
  });
  await test('the official season picker offers a retry on network failure and hides it when the official series list is empty', async () => {
    let attempts = 0;
    const ui = await mount('SeasonPicker', {
      findSeriesSeasons: async () => {
        if (++attempts === 1) throw new Error('NETWORK_ERROR');
        return { official: true, results: [] };
      },
    }, { seriesId: '7550000000000000006', active: true, seriesList: [] });
    await ui.flush();
    assert.match(ui.text(), /系列剧查询失败/);
    ui.button('重新查找').props.onClick();
    await ui.flush();
    assert.match(ui.text(), /暂未找到其他季/);
    assert.equal(ui.button('重新查找'), undefined);
    ui.unmount();
  });
  await test('the official season picker exposes a separate reservation action during refresh and shows confirmed state', async () => {
    const current = { season: 6, series_id: '7550000000000000006', series_title: '当前剧集', playable: true };
    const next = { season: 7, series_id: '7550000000000000007', series_title: '下一季', playable: false, upcoming: true, reservationId: '7550000000000000019' };
    const lookups = [], changes = [];
    const accountLibrary = {
      signedIn: true, lists: { pendingReservations: { loaded: false, items: [], busy: true } },
      change: async action => { changes.push(action); return { success: true }; },
    };
    const ui = await mount('SeasonPicker', {
      findSeriesSeasons: async (id, options) => {
        lookups.push([id, options]);
        return { official: true, results: [current, next] };
      },
      searchResolve: () => assert.fail('upcoming season must not enter playback'),
    }, {
      seriesId: current.series_id, active: true, seriesList: [],
      onSwitch: () => assert.fail('upcoming season must not switch the player'),
      accountLibrary,
    });
    await ui.flush();
    assert.deepEqual(lookups, [[current.series_id, undefined]]);
    const reserve = ui.button('预约');
    assert.match(ui.text(), /下一季待上线/);
    assert.ok(reserve.props.className.includes('player-season-reservation'));
    assert.equal(reserve.props.disabled, false);
    await reserve.props.onClick();
    assert.equal(changes[0].item.id, next.series_id);
    assert.equal(changes[0].item.reservationId, next.reservationId);
    assert.equal(changes[0].value, true);
    ui.setProps({ accountLibrary: {
      ...accountLibrary,
      lists: { pendingReservations: { loaded: true, busy: true, items: [
        { id: next.series_id, reservationId: '7550000000000000020', online: false },
      ] } },
    } });
    await ui.flush();
    assert.match(ui.text(), /待上线 · 已预约/);
    const cancel = ui.button('取消预约');
    assert.equal(cancel.props.disabled, false);
    await cancel.props.onClick();
    assert.equal(changes[1].value, false);
    ui.setProps({ accountLibrary: { signedIn: false, lists: {} } });
    await ui.flush();
    assert.equal(ui.button('登录后可预约').props.disabled, true);
    assert.doesNotMatch(ui.text(), /已预约/);
    ui.unmount();
  });
  await test('closing a loading detail ignores its late result', async () => {
    const pending = deferred();
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'A', series_title: 'A' }] }), searchResolve: () => pending.promise, getSeriesEpisodes: async () => ok(detail('A')) });
    await ui.flush(); ui.find(n => n.props.className === 'browse-card').props.onClick(); ui.render();
    assert.ok(ui.find(n => n.props.className?.split(' ').includes('browse-drawer-loading')));
    assert.match(ui.text(), /A正在加载分集…/);
    const close = ui.find(n => n.type === 'button' && n.props.title === '关闭');
    assert.equal(!!close.props.disabled, false, 'loading drawer must remain cancellable');
    close.props.onClick(); pending.resolve(ok(detail('A'))); await ui.flush();
    assert.equal(ui.find(n => n.props.role === 'dialog'), undefined, 'closed drawer reopened');
    ui.unmount();
  });
  await test('browse play starts an undownloaded episode', async () => {
    let payload;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'A', series_title: 'A' }] }), searchResolve: async () => ok(detail('A')), getSeriesEpisodes: async () => ok(detail('A')), playSeries: async p => { payload = p; return { success: true }; } });
    await ui.flush(); ui.find(n => n.props.className === 'browse-card').props.onClick(); await ui.flush();
    await ui.button('立即播放').props.onClick(); assert.equal(payload?.vidIndex, 1); ui.unmount();
  });
  await test('late old online prepare cannot replace latest episode, and unmount releases it', async () => {
    const first = deferred(), second = deferred(), released = [], requested = [];
    const ui = await mount('Player', { getSeriesList: async () => [{ series_id: 'A' }], getSeriesEpisodes: async () => ok(detail('A')), getPlaybackPosition: async () => null, prepareOnlinePlay: p => { requested.push(p); return requested.length === 1 ? first.promise : second.promise; }, releaseOnlinePlay: async p => released.push(p) });
    await ui.flush();
    const controls = () => ui.find(n => n.props.onEpisodeChange);
    assert.ok(controls(), ui.text());
    controls().props.onEpisodeChange(1); ui.render(); await ui.flush();
    controls().props.onEpisodeChange(2); ui.render();
    second.resolve({ success: true, url: 'hongguo-stream://new', streamId: 'new' }); await ui.flush();
    first.resolve({ success: true, url: 'hongguo-stream://old', streamId: 'old' }); await ui.flush();
    assert.equal(ui.find(n => n.type === 'video')?.props.src, 'hongguo-stream://new');
    assert.ok(requested.every(p => p.requestId), 'each prepare must be cancellable');
    assert.ok(requested.every(p => p.allowLowerQuality === true), 'automatic online quality may accept a lower complete source');
    const prepared = requested.length;
    ui.find(n => n.type === 'video').props.onError({ currentTarget: { error: { code: 2 } } });
    ui.render();
    assert.ok(requested.length > prepared || ui.button('重试') || ui.button('在线播放'), 'network error must retry or offer another attempt');
    assert.ok(!ui.text().includes('当前片源无法正常解码'), 'network error must not claim decoder failure');
    ui.unmount(); assert.ok(released.some(p => p.streamId === 'old')); assert.ok(released.some(p => p.streamId === 'new'));
  });
  await test('browse navigation prepares the requested missing episode without waiting for a download', async () => {
    const requested = [];
    const ui = await mount('Player', { getSeriesList: async () => [{ series_id: 'A' }], getSeriesEpisodes: async () => ok(detail('A')), getPlaybackPosition: async () => null, prepareOnlinePlay: async p => { requested.push(p); return { success: true, url: 'hongguo-stream://target' }; } }, { target: { seriesId: 'A', vidIndex: 2, ts: 123 } });
    await ui.flush(); assert.equal(requested.length, 1); assert.equal(requested[0].vidIndex, 2); ui.unmount();
  });
  await test('download latest parse wins over a late earlier parse', async () => {
    const first = deferred(), second = deferred(); let count = 0;
    const ui = await mount('HongguoDownload', { hongguoResolve: () => ++count === 1 ? first.promise : second.promise });
    ui.button('粘贴链接').props.onClick(); ui.render();
    const input = () => ui.find(n => n.props['aria-label'] === '短剧分享链接或剧集 ID');
    input().props.onChange({ target: { value: 'A' } }); ui.render(); input().props.onKeyDown({ key: 'Enter' }); ui.render();
    input().props.onChange({ target: { value: 'B' } }); ui.render(); input().props.onKeyDown({ key: 'Enter' });
    second.resolve(ok(detail('B'))); await ui.flush(); first.resolve(ok(detail('A'))); await ui.flush();
    assert.ok(ui.text().includes('《B》')); assert.ok(!ui.text().includes('《A》')); ui.unmount();
  });
  await test('download play opens the selected series in the library without downloading', async () => {
    for (const id of ['123', 'xifan:test:123', 'hema:123']) {
      let navigate, downloaded = false, played;
      const app = await mount('../App', { getAppInfo: async () => ({}), onNavigate: fn => { navigate = fn; return () => {}; } });
      const ui = await mount('HongguoDownload', { playSeries: async p => { played = p; navigate({ page: 'player', payload: p }); return { success: true }; }, hongguoDownloadBatch: async () => { downloaded = true; } });
      const data = detail(id); data.episodes[0].locked = true;
      ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render();
      const button = ui.button('立即播放'); assert.ok(button, 'selected-series header must expose play');
      await button.props.onClick(); await ui.flush(); app.render();
      assert.equal(played.seriesId, id); assert.equal(played.vidIndex, 2); assert.equal(downloaded, false);
      const player = app.find(n => n.props.target?.seriesId === id); assert.ok(player); assert.equal(player.props.active, true); assert.equal(player.props.target.vidIndex, 2);
      ui.unmount(); app.unmount();
    }
  });
  await test('download play disables fully locked series', async () => {
    let called = false; const data = detail('hema:123'); data.episodes.forEach(ep => { ep.locked = true; });
    const ui = await mount('HongguoDownload', { playSeries: async () => { called = true; } });
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render();
    const button = ui.button('立即播放'); assert.ok(button); assert.equal(button.props.disabled, true);
    await button.props.onClick(); assert.equal(called, false); ui.unmount();
  });
  await test('download play prevents duplicate requests and exposes failures', async () => {
    const pending = deferred(); let calls = 0;
    const ui = await mount('HongguoDownload', { playSeries: () => { calls++; return pending.promise; } });
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(detail('123')); ui.render();
    const button = ui.button('立即播放'); assert.ok(button); button.props.onClick(); button.props.onClick(); ui.render();
    assert.equal(calls, 1); assert.ok(ui.find(n => n.type === 'button' && n.props.disabled && n.children.some(c => c?.children?.includes('正在打开…'))));
    pending.resolve({ success: false, error: '打开失败示例' }); await ui.flush();
    assert.ok(ui.text().includes('打开失败示例')); assert.equal(ui.button('立即播放').props.disabled, false); ui.unmount();
  });
  await test('download ignores search selection after leaving its search panel', async () => {
    const ui = await mount('HongguoDownload', { hongguoResolve: async () => ok(detail('B')) });
    const oldSearchResult = ui.find(n => n.props.onSelectSeries).props.onSelectSeries;
    ui.button('粘贴链接').props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '短剧分享链接或剧集 ID').props.onChange({ target: { value: 'B' } }); ui.render();
    ui.button('获取剧集').props.onClick(); await ui.flush(); oldSearchResult(detail('A')); ui.render();
    assert.ok(ui.text().includes('《B》')); assert.ok(!ui.text().includes('《A》')); ui.unmount();
  });
  await test('download includes App fallback episodes by default and bounds enormous ranges', async () => {
    const data = detail('A'); data.web_accessible_episodes = 1; data.episodes[0].web_available = true; data.episodes[1].web_available = false;
    const ui = await mount('HongguoDownload', {});
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render();
    assert.ok(ui.button('下载选中集数 (2/2)'), 'web-unavailable episodes remain selected for the App fallback');
    assert.ok(ui.text().includes('网页源提供前 1 集，后续集数自动尝试 App 片源'));
    ui.find(n => n.props['aria-label'] === '选择集数范围').props.onChange({ target: { value: '1-999999999' } }); ui.render();
    vm.runInNewContext('apply()', { apply: ui.button('应用').props.onClick }, { timeout: 100 }); ui.render();
    assert.ok(ui.button('下载选中集数 (2/2)'), 'manual selection must keep the API fallback available'); ui.unmount();
  });
  await test('reselecting active search tab preserves pending search selection', async () => {
    const ui = await mount('HongguoDownload', {});
    const searchResult = ui.find(n => n.props.onSelectSeries).props.onSelectSeries;
    ui.button('搜索剧集').props.onClick();
    // React does not rerender when setTab receives the same value.
    searchResult(detail('A')); ui.render();
    assert.ok(ui.text().includes('《A》')); ui.unmount();
  });
  await test('browse categories: comic then real returns cached cards and ignores late comic', async () => {
    const pendingComic = deferred(); let realCalls = 0;
    const list = title => ({ success: true, results: [{ series_id: title, series_title: title }], totalPages: 1 });
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, { slug: 'comic', label: '漫画' }], browseList: async p => p.category === 'comic' ? pendingComic.promise : p.category === 'comic-drama' ? list('动态漫剧') : (realCalls++, list('真人缓存')) }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await ui.flush(); const callsBeforeSwitch = realCalls;
    ui.button('漫画').props.onClick(); await ui.flush();
    ui.button('真人剧').props.onClick();
    pendingComic.resolve({ success: true, results: [], unsupported: true, emptyMessage: '这里是图文漫画，暂不支持视频下载；看动态漫画请切换“漫剧”。' }); await Promise.resolve(); await Promise.resolve(); await ui.flush();
    assert.equal(realCalls, callsBeforeSwitch + 1, 'returning to a category must request its next batch or restart at the end');
    assert.ok(ui.text().includes('真人缓存')); assert.ok(!ui.text().includes('这里是图文漫画'));
    ui.button('漫画').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('这里是图文漫画，暂不支持视频下载'));
    assert.ok(!ui.text().includes('暂时没能加载剧集'));
    ui.button('查看漫剧').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('动态漫剧')); ui.unmount();
  });
  await test('browse categories: timeout ends skeleton and retry rejects the old response', async () => {
    const pending = deferred(); let calls = 0; let hang = true;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => { calls++; return hang ? pending.promise : Promise.resolve({ success: true, results: [{ series_id: 'retry', series_title: '重试成功' }] }); } });
    await ui.flush(); ui.advanceTimers(30000); await ui.flush();
    assert.ok(ui.text().includes('超时'), 'hanging IPC must become a visible timeout');
    assert.equal(ui.find(n => n.props.className === 'browse-loading-state'), undefined);
    hang = false;
    ui.button('重新加载').props.onClick(); await ui.flush();
    pending.resolve({ success: true, results: [{ series_id: 'old', series_title: '旧片单' }] }); await ui.flush();
    assert.ok(ui.text().includes('重试成功')); assert.ok(!ui.text().includes('旧片单')); ui.unmount();
  });
  await test('browse keeps the current cards while a genre refresh is pending', async () => {
    const pending = deferred();
    const ui = await mount('Browse', {
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: ({ genre }) => genre
        ? pending.promise
        : Promise.resolve({ success: true, results: [{ series_id: 'all', series_title: '全部片单' }], genres: [{ slug: 'romance', label: '爱情' }], total: 1, totalPages: 1 }),
    });
    await ui.flush();
    assert.ok(ui.text().includes('全部片单'));
    ui.button('爱情').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('全部片单'), 'old cards must stay while the genre request is pending');
    assert.ok(ui.text().includes('正在更新片单'));
    assert.equal(ui.find(n => n.props.className === 'browse-loading-state'), undefined);
    pending.resolve({ success: true, results: [{ series_id: 'romance', series_title: '爱情片单' }], total: 1, totalPages: 1 });
    await ui.flush();
    assert.ok(ui.text().includes('爱情片单'));
    ui.unmount();
  });
  await test('browse shows the last persisted page immediately on the next launch', async () => {
    const first = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'cached', series_title: '上次片单' }], total: 1, totalPages: 1, sourceUrl: 'https://hongguoduanju.com/category/real-drama' }) }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await first.flush();
    assert.ok(first.text().includes('上次片单'));
    first.unmount();
    const pending = deferred();
    const second = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => pending.promise }, {}, first.localStorage);
    await second.flush();
    assert.ok(second.text().includes('上次片单'), 'persisted catalog must render before the network finishes');
    second.button('刷新片单').props.onClick(); await second.flush();
    assert.ok(second.text().includes('正在更新片单'), 'a forced refresh must keep cached cards visible');
    pending.resolve({ success: true, results: [{ series_id: 'fresh', series_title: '新片单' }], total: 1, totalPages: 1 });
    await second.flush();
    assert.ok(second.text().includes('新片单'));
    second.unmount();
  });
  await test('browse only requests a genre after it is selected', async () => {
    const calls = [];
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
      calls.push(request);
      return { success: true, results: [{ series_id: request.genre || 'all', series_title: '片单' }], genres: [{ slug: 'romance', label: '爱情' }, { slug: 'city', label: '都市' }] };
    } });
    await ui.flush();
    const initial = calls.length;
    for (const label of ['爱情', '都市']) {
      ui.button(label).props.onMouseEnter?.();
      ui.button(label).props.onFocus?.();
    }
    await ui.flush();
    assert.equal(calls.length, initial, 'hover and focus must not start background catalog requests');
    ui.button('爱情').props.onClick(); await ui.flush();
    assert.equal(calls.length, initial + 1, 'selecting a genre must request it once');
    assert.equal(calls.at(-1).genre, 'romance');
    ui.unmount();
  });
  await test('browse App route defaults to dynamic genres and cursor paging with a first-page preview', async () => {
    const calls = [];
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, ...['hot-drama', 'hot-real-drama', 'hot-comic-drama', 'hot-ai-drama'].map(slug => ({ slug, label: slug }))],
      browseList: async request => {
        calls.push(request);
        return { success: true, results: [{ series_id: String(request.page), series_title: 'App片单' + request.page }], total: 0, totalPages: 0, hasMore: request.page < 3, genres: [{ slug: 'cate_42', label: '都市' }] };
      },
    });
    await ui.flush();
    assert.ok(calls.every(call => call.catalogChannel === 'app'), 'the initial Hongguo catalog must use the App route');
    assert.equal(ui.find(n => n.props['aria-label'] === '红果目录线路').props.value, 'app');
    assert.equal(ui.nodes().filter(n => n.props.className?.startsWith('browse-cat ') && n.children[0]?.startsWith?.('hot-')).length, 4);
    assert.ok(!ui.text().includes('共 800 部'));
    const persisted = JSON.parse(ui.localStorage.getItem('hongguo.catalog.page.v1') || '[]');
    assert.ok(persisted.some(entry => entry.key.includes('"app"') && entry.key.includes('real-drama')), 'App first page may be persisted as a stale preview');
    assert.ok(!persisted.some(entry => entry.key.includes('"app"') && entry.key.includes(',2]')), 'App page 2 must not be persisted');
    ui.button('都市').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).genre, 'cate_42');
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).page, 2);
    ui.button('上一页').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 1 页'));
    ui.button('下一页').props.onClick(); await ui.flush();
    const beforeRefresh = calls.length;
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.equal(calls.length, beforeRefresh + 1, 'refresh must request exactly one new first page');
    assert.equal(calls.at(-1).page, 1);
    assert.equal(calls.at(-1).forceRefresh, true);
    assert.ok(ui.text().includes('第 1 页'));
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(calls.length, beforeRefresh + 2, 'a new App session must not reuse old later-page cards');
    ui.button('hot-comic-drama').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).category, 'hot-comic-drama');
    assert.equal(calls.at(-1).genre, '');
    assert.equal(calls.at(-1).page, 1);
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'xifan' } }); await ui.flush();
    assert.equal(ui.find(n => n.props['aria-label'] === '红果目录线路'), undefined);
    assert.equal(calls.at(-1).catalogChannel, undefined, 'other providers must not receive the Hongguo route');
    ui.unmount();
  });
  await test('browse category clicks advance each discovery catalog while four heat rankings stay fixed', async () => {
    const calls = [];
    const slugs = ['real-drama', 'comic-drama', 'ai-drama'];
    const ranks = ['hot-drama', 'hot-real-drama', 'hot-comic-drama', 'hot-ai-drama'];
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [...slugs, ...ranks].map(slug => ({ slug, label: slug })),
      browseList: async request => {
        calls.push(request);
        return { success: true, results: [{ series_id: `${request.category}:${request.genre}:${request.page}`, series_title: `${request.category}第${request.page}批` }],
          hasMore: request.page < 3, genres: request.category.startsWith('hot-') ? [] : [{ slug: 'cate_165', label: '悬疑' }] };
      },
    });
    await ui.flush();
    for (const slug of slugs) {
      if (slug !== 'real-drama') { ui.button(slug).props.onClick(); await ui.flush(); }
      ui.button(slug).props.onClick(); await ui.flush();
      assert.equal(calls.at(-1).page, 2, `${slug} must advance when clicked again`);
      assert.ok(ui.text().includes(`${slug}第2批`));
    }
    ui.button('real-drama').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).page, 3, 'returning to a category continues from its last successful batch');
    ui.button('悬疑').props.onClick(); await ui.flush();
    ui.button('悬疑').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).genre, 'cate_165');
    assert.equal(calls.at(-1).page, 2, 'repeated genre clicks also change batch');
    for (const slug of ranks) {
      ui.button(slug).props.onClick(); await ui.flush();
      assert.equal(calls.at(-1).page, 1);
      const count = calls.length;
      ui.button(slug).props.onClick(); await ui.flush();
      assert.equal(calls.length, count, 'repeated ranking clicks must preserve real heat order');
    }
    ui.unmount();
  });
  await test('browse category batches wrap at the end and retry failed cursors without skipping', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    let fail = true;
    const h = fixture(call => {
      if (call.body.offset === 15 && fail) { fail = false; throw Object.assign(new Error('fixture'), { code: 'ECONNRESET' }); }
      const payload = categoryPayload(String(7000001 + call.body.offset), call.body.offset + 15, call.body.offset < 15, 1);
      payload.data.video_data[0].title = `换批游标${call.body.offset}`;
      return payload;
    });
    const ui = await mount('Browse', { getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }], browseList: request => h.browse(request) });
    await ui.flush();
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('换批游标0'), 'failed category changes keep the previous cards');
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 15, 'the category click retries the failed batch');
    assert.ok(ui.text().includes('换批游标15'));
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 0, 'last-page category clicks start a new cursor chain');
    assert.ok(ui.text().includes('换批游标0'));
    h.advance(121000);
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('分页记录已失效'));
    ui.button('真人剧').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 0, 'another category click recovers an expired cursor at the first page');
    assert.ok(!ui.text().includes('分页记录已失效'));
    ui.unmount();
  });
  await test('browse change batch follows real App cursors without repeating the fixed first page', async () => {
    const { fixture, categoryPayload } = require('../../scripts/check-app-catalog.cjs');
    let fail = false;
    const h = fixture(call => {
      if (fail) throw Object.assign(new Error('fixture reset'), { code: 'ECONNRESET' });
      const offset = call.body.offset;
      const payload = categoryPayload(String(7000001 + offset), offset + 15, offset < 30, 1);
      payload.data.video_data[0].title = `真实游标片单${offset}`;
      return payload;
    });
    const ui = await mount('Browse', {
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: options => h.browse(options),
    });
    await ui.flush();
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('来源返回的短剧及顺序未变化'));
    assert.ok(ui.text().includes('换一批'), 'fixed first-page results need a visible way to discover different dramas');
    ui.button('换一批').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 15);
    assert.ok(ui.text().includes('真实游标片单15'));
    assert.ok(!ui.text().includes('真实游标片单0'));
    fail = true;
    ui.button('换一批').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('真实游标片单15'), 'failed next batches keep the loaded cards');
    assert.equal(ui.button('换一批').props.disabled, true, 'failed page transitions must be retried before skipping ahead');
    fail = false;
    await ui.button('重试').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 30, 'retry must retain the same cursor');
    assert.ok(ui.text().includes('真实游标片单30'));
    assert.equal(ui.button('换一批').props.disabled, true, 'the last page has no invented next batch');
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.equal(h.calls.at(-1).body.offset, 0);
    assert.equal(ui.button('换一批').props.disabled, false, 'refresh must start a new usable cursor chain');
    ui.unmount();
  });
  await test('browse change batch supports numbered catalogs and preserves genre filters', async () => {
    const calls = [];
    const ui = await mount('Browse', {
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: async options => {
        calls.push(options);
        return { success: true, results: [{ series_id: `xifan:A:${options.page}`, series_title: `分类片单${options.page}` }],
          total: 4, totalPages: 2, genres: [{ slug: 'romance', label: '爱情' }] };
      },
    });
    await ui.flush();
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'xifan' } }); await ui.flush();
    ui.button('爱情').props.onClick(); await ui.flush();
    assert.ok(ui.button('换一批'));
    ui.button('换一批').props.onClick(); await ui.flush();
    assert.equal(calls.at(-1).page, 2);
    assert.equal(calls.at(-1).source, 'xifan');
    assert.equal(calls.at(-1).genre, 'romance');
    assert.ok(ui.text().includes('分类片单2'));
    assert.equal(ui.button('换一批').props.disabled, true);
    ui.unmount();
  });
  await test('browse forced catalog refresh reports recovery and isolates stale results', async () => {
    const { fixture, categoryPayload, rankPayload } = require('../../scripts/check-app-catalog.cjs');
    let mode = 'ok', resolveLate;
    const rankPage = call => {
      const payload = rankPayload('hot-drama');
      payload.data.next_offset = Number(call.values?.offset || 0) + 29;
      return payload;
    };
    const h = fixture(call => {
      if (mode === 'fail') throw Object.assign(new Error('fixture reset'), { code: 'ECONNRESET' });
      if (mode === 'late') return new Promise(resolve => { resolveLate = () => resolve(rankPage(call)); });
      if (mode === 'hang') return new Promise(() => {});
      if (mode === 'changed') {
        const payload = rankPage(call);
        payload.data.cell_view.cell_data[0].video_data.series_id = '7697209269287914522';
        payload.data.cell_view.cell_data[0].video_data.title = '更新后的短剧';
        return payload;
      }
      return call.url.includes('/bookmall/') ? rankPage(call) : categoryPayload('7000001', 37, true, 1);
    });
    const requests = [];
    const ui = await mount('Browse', {
      getSeriesList: async () => [],
      browseCategories: async () => [{ slug: 'real-drama', label: '真人剧' }, { slug: 'hot-drama', label: '综合热播榜' }],
      browseList: request => {
        requests.push({ ...request });
        return request.source === 'xifan'
          ? Promise.resolve({ success: true, results: [{ series_id: 'xifan:A:1', series_title: '西饭片单' }], genres: [] })
          : h.browse(request);
      },
    });
    await ui.flush();
    ui.button('综合热播榜').props.onClick(); await ui.flush();
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 2 页'), ui.text().slice(-800));
    const beforeRefresh = h.calls.length;
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.equal(requests.at(-1).forceRefresh, true, 'the user refresh must bypass the App catalog cache');
    assert.equal(h.calls.length, beforeRefresh + 1, 'the forced refresh must issue one current first-page request');
    assert.ok(ui.text().includes('已重新获取 1 部短剧，已返回第一页。'), 'a later-page refresh needs explicit first-page feedback');
    assert.ok(ui.text().includes('第 1 页'));
    assert.ok(ui.text().includes('测试 & 剧'), 'the existing cards must remain visible after an unchanged refresh');
    const beforeNext = h.calls.length;
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(h.calls.length, beforeNext + 1);
    assert.equal(h.calls.at(-1).values.offset, '29', 'the refreshed first page must expose its new cursor');
    assert.ok(ui.text().includes('第 2 页'));

    mode = 'fail';
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('失败'), 'a failed refresh must show the existing error');
    assert.ok(!ui.text().includes('已重新获取'), 'a failed refresh must clear the older success notice');
    assert.ok(ui.text().includes('测试 & 剧'), 'the old page must remain visible after a failed refresh');

    mode = 'ok';
    await ui.button('重试').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('已重新获取 1 部短剧，已返回第一页。'), 'retry after a failed later-page refresh must retain first-page context');
    const beforeSamePage = h.calls.length;
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.equal(h.calls.length, beforeSamePage + 1);
    assert.ok(ui.text().includes('刷新完成：来源榜单顺序未变化（1 部）。'), 'a same-page refresh with unchanged source order needs explicit feedback');
    mode = 'changed';
    await ui.button('刷新片单').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('刷新完成：片单已更新（1 部）。'), 'a changed result must report the successful update');
    assert.ok(ui.text().includes('更新后的短剧'));
    mode = 'ok';
    ui.button('下一页').props.onClick(); await ui.flush();
    mode = 'late';
    ui.button('刷新片单').props.onClick();
    ui.render();
    await Promise.resolve(); await Promise.resolve();
    assert.equal(typeof resolveLate, 'function', 'the late refresh must reach the App catalog');
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'xifan' } });
    await ui.flush();
    resolveLate();
    await ui.flush();
    assert.ok(ui.text().includes('西饭片单'));
    assert.ok(!ui.text().includes('已重新获取'), 'a late response must not restore success feedback after switching source');

    mode = 'ok';
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'hongguo' } });
    await ui.flush();
    mode = 'hang';
    ui.button('刷新片单').props.onClick();
    ui.render();
    await Promise.resolve(); await Promise.resolve();
    h.advance(4000);
    await ui.flush();
    assert.ok(ui.text().includes('App 目录加载超时'));
    assert.ok(!ui.text().includes('已重新获取'), 'a timeout must not leave success feedback behind');
    ui.unmount();
  });
  await test('browse catalog route switching isolates late replies and remembers the web preference', async () => {
    const oldApp = deferred(), calls = [];
    let waiting = true;
    const ui = await mount('Browse', {
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: request => {
        calls.push(request);
        return request.catalogChannel === 'app' && waiting ? oldApp.promise
          : Promise.resolve({ success: true, results: [{ series_id: request.catalogChannel, series_title: request.catalogChannel === 'web' ? '官网片单' : 'App当前片单' }], genres: [] });
      },
    });
    await ui.flush();
    const route = () => ui.find(n => n.props['aria-label'] === '红果目录线路');
    assert.ok(route(), 'Hongguo needs a manual catalog route selector');
    route().props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.ok(ui.text().includes('官网片单'));
    waiting = false;
    oldApp.resolve({ success: true, results: [{ series_id: 'old', series_title: '过期App片单' }] }); await ui.flush();
    assert.ok(!ui.text().includes('过期App片单'));
    route().props.onChange({ target: { value: 'app' } }); await ui.flush();
    assert.ok(ui.text().includes('App当前片单'), 'App must not reuse the website page cache');
    const beforeReturn = calls.length;
    route().props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.ok(ui.text().includes('官网片单'));
    assert.equal(calls.length, beforeReturn, 'returning to web may reuse only its own memory cache');
    assert.equal(ui.localStorage.getItem('hongguo.catalog.channel.v1'), 'web');
    const storage = ui.localStorage;
    ui.unmount();
    const next = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => new Promise(() => {}) }, {}, storage);
    await next.flush();
    assert.equal(next.find(n => n.props['aria-label'] === '红果目录线路').props.value, 'web');
    assert.ok(next.text().includes('官网片单'), 'existing web page cache keys must remain readable');
    next.unmount();
  });
  await test('browse App revisiting the second page always asks the backend for its current session', async () => {
    const calls = [];
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
      calls.push(request);
      return { success: true, results: [{ series_id: String(request.page), series_title: 'App第' + request.page + '页' }], total: 0, totalPages: 0, hasMore: true, genres: [] };
    } });
    await ui.flush();
    ui.button('下一页').props.onClick(); await ui.flush();
    ui.button('上一页').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第 1 页'));
    const beforeSecondVisit = calls.length;
    ui.button('下一页').props.onClick(); await ui.flush();
    assert.equal(calls.length, beforeSecondVisit + 1, 'App must not reuse a frontend page from an older backend session');
    assert.equal(calls.at(-1).page, 2);
    assert.equal(calls.at(-1).catalogChannel, 'app');
    ui.unmount();
  });
  await test('browse App route failure waits for an explicit switch to web', async () => {
    const calls = [];
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async request => {
      calls.push(request);
      return request.catalogChannel === 'web' ? { success: true, results: [{ series_id: 'web', series_title: '官网可用片单' }] } : { success: false, error: 'App暂不可用' };
    } });
    await ui.flush();
    assert.ok(ui.text().includes('App暂不可用'));
    assert.ok(calls.every(call => call.catalogChannel === 'app'), 'App failure must not silently mix website results');
    ui.find(n => n.props['aria-label'] === '红果目录线路').props.onChange({ target: { value: 'web' } }); await ui.flush();
    assert.ok(ui.text().includes('官网可用片单'));
    assert.ok(!ui.text().includes('App暂不可用'));
    ui.unmount();
  });
  await test('browse custom sources ignore persisted pages and refresh after configuration changes', async () => {
    const custom = 'custom:550e8400-e29b-41d4-a716-446655440000';
    const key = 'hongguo.catalog.page.v1';
    const legacy = JSON.stringify([{ key: JSON.stringify([custom, 'real-drama', '', 1]), results: [{ series_id: custom + ':1', series_title: '旧站片单' }], meta: { total: 1, totalPages: 1, genres: [] }, savedAt: Date.now() }]);
    const storage = { value: legacy, getItem(k) { return k === key ? this.value : null; }, setItem(k, value) { if (k === key) this.value = value; } };
    let calls = 0;
    const ui = await mount('Browse', {
      getMediaSources: async () => ({ success: true, sources: [{ id: 'hongguo', label: '红果' }, { id: custom, label: '自定义源' }] }),
      getSeriesList: async () => [], browseCategories: async () => [],
      browseList: async request => request.source === custom
        ? { success: true, results: [{ series_id: custom + ':1', series_title: ++calls === 1 ? '当前站片单' : '改址后片单' }] }
        : { success: true, results: [] },
    }, {}, storage);
    await ui.flush();
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: custom } }); await ui.flush();
    assert.ok(ui.text().includes('当前站片单'), 'a custom source must fetch current data instead of trusting old persisted cards');
    assert.ok(!ui.text().includes('旧站片单'));
    assert.equal(storage.value, legacy, 'custom catalog results must not be persisted');
    ui.dispatchEvent(new Event('custom-sources-changed')); await ui.flush();
    assert.ok(ui.text().includes('改址后片单'), 'configuration changes must invalidate the custom source memory cache');
    assert.equal(calls, 2);
    assert.equal(storage.value, legacy);
    ui.unmount();
  });
  await test('browse invalidation without a replacement request still clears the skeleton', async () => {
    const pending = deferred();
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => pending.promise });
    await ui.flush();
    assert.ok(ui.find(n => n.props.className === 'browse-loading-state'));
    ui.setProps({ active: false }); ui.render();
    ui.advanceTimers(30000); await ui.flush();
    assert.equal(ui.find(n => n.props.className === 'browse-loading-state'), undefined, 'an invalidated request must not leave an endless skeleton');
    ui.unmount();
  });
  await test('browse categories: cancel is immediate and cached cards survive refresh errors', async () => {
    const pending = deferred(); let calls = 0; let hang = false;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: () => { calls++; return hang ? pending.promise : Promise.resolve({ success: true, results: [{ series_id: 'saved', series_title: '已加载片单' }] }); } }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await ui.flush(); const refresh = ui.button('刷新片单'); assert.ok(refresh, 'cached results need an explicit refresh'); hang = true; refresh.props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('已加载片单'));
    const cancel = ui.button('取消加载'); assert.ok(cancel, 'loading must remain cancellable'); cancel.props.onClick(); ui.render();
    assert.ok(ui.text().includes('已取消')); assert.ok(ui.text().includes('已加载片单'));
    pending.resolve({ success: false, error: '来源不可用' }); await ui.flush();
    assert.ok(!ui.text().includes('来源不可用'), 'cancelled request must not overwrite cancellation');
    ui.button('重试').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('来源不可用')); assert.ok(ui.text().includes('已加载片单')); ui.unmount();
  });

  await test('xifan browse source switch rejects late lists without redundant toolbar shortcuts', async () => {
    const old = deferred(), pages = []; let calls = 0;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: p => p.source === 'xifan' ? (pages.push(p.page), Promise.resolve({ success: true, results: [{ series_id: 'X', series_title: '西饭片单' }], genres: [{ slug: '68', label: '都市' }], total: 0, totalPages: 0, hasMore: p.page === 1 })) : ++calls === 1 ? Promise.resolve({ success: true, results: [{ series_id: 'H', series_title: '红果片单' }], sourceUrl: 'https://www.hongguoduanju.com/category/real-drama' }) : old.promise }, {}, memoryStorage({ 'hongguo.catalog.channel.v1': 'web' }));
    await ui.flush();
    assert.equal(ui.button('搜索短剧'), undefined);
    assert.equal(ui.button('打开来源页面'), undefined);
    ui.button('刷新片单').props.onClick(); ui.render();
    const source = ui.find(n => n.props['aria-label'] === '短剧来源'); assert.ok(source, 'source selector missing');
    source.props.onChange({ target: { value: 'xifan' } }); await ui.flush();
    old.resolve({ success: true, results: [{ series_id: 'late', series_title: '旧红果片单' }] }); await ui.flush();
    assert.ok(ui.text().includes('西饭片单')); assert.ok(!ui.text().includes('旧红果片单'));
    assert.ok(ui.button('都市'));
    ui.button('下一页').props.onClick(); await ui.flush(); assert.equal(pages.at(-1), 2); assert.equal(ui.button('下一页').props.disabled, true); assert.ok(ui.text().includes('第 2 页'));
    ui.button('上一页').props.onClick(); await ui.flush(); assert.ok(ui.text().includes('第 1 页')); ui.unmount();
  });
  await test('all-source search merges both sources and resolves the original source ID', async () => {
    const first = deferred(), second = deferred(), calls = [], resolved = [], picked = [];
    const ui = await mount('SearchPanel', { searchSeries: (kw, options) => { calls.push([kw, options.source]); return options.source === 'hongguo' ? first.promise : options.source === 'xifan' ? second.promise : Promise.resolve({ success: true, results: [] }); }, searchResolve: async id => { resolved.push(id); return ok(detail(id)); } }, { onSelectSeries: d => picked.push(d) });
    assert.equal(ui.find(n => n.props['aria-label'] === '短剧来源').props.value, 'all');
    assert.ok(ui.find(n => n.type === 'option' && n.props.value === 'all'));
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '同名剧' } }); ui.render(); ui.button('搜索').props.onClick();
    assert.deepEqual(calls, [['同名剧', 'hongguo'], ['同名剧', 'xifan'], ['同名剧', 'hema']], 'all searches start without waiting for each other');
    second.resolve({ success: true, results: [{ series_id: 'xifan:test:123', series_title: '同名剧' }] });
    first.resolve({ success: true, results: [{ series_id: '123', series_title: '同名剧' }] }); await ui.flush();
    const cards = ui.nodes().filter(n => n.props.className?.startsWith('search-card '));
    assert.equal(cards.length, 2, 'same title across sources must remain separately selectable');
    assert.ok(ui.nodes().some(n => n.props.className === 'badge' && n.children.includes('红果短剧')));
    assert.ok(ui.nodes().some(n => n.props.className === 'badge' && n.children.includes('西饭短剧')));
    cards[1].props.onClick(); await ui.flush(); assert.equal(resolved[0], 'xifan:test:123'); assert.equal(picked[0].series_id, 'xifan:test:123'); ui.unmount();
  });
  await test('season search ranks matching titles and exposes supplemental failures without hiding results', async () => {
    const exact = { series_id: '123', series_title: '双子房客' }, next = { series_id: '124', series_title: '双子房客第三季' };
    const ui = await mount('SearchPanel', { searchSeries: async (_kw, { source }) => source === 'hongguo'
      ? { success: true, results: [{ series_id: '125', series_title: '其他短剧' }, next, exact, exact], partial: true, error: '补充搜索未完成：连接超时' }
      : { success: true, results: [] } });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '双子房客' } }); ui.render(); ui.button('搜索').props.onClick(); await ui.flush();
    const cards = ui.nodes().filter(n => n.props.className?.startsWith('search-card '));
    assert.deepEqual(cards.map(card => card.props.title), ['点击查看并下载: 双子房客', '点击查看并下载: 双子房客第三季', '点击查看并下载: 其他短剧']);
    assert.ok(ui.text().includes('标题匹配 · 2'));
    const secondary = ui.find(n => n.type === 'details' && n.props.className === 'search-secondary');
    assert.ok(secondary && !secondary.props.open, 'other results remain available in a collapsed group');
    assert.ok(ui.text().includes('补充搜索未完成：连接超时')); assert.ok(ui.find(n => n.props.role === 'status'));
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '新的剧名' } }); ui.render();
    assert.ok(!ui.text().includes('补充搜索未完成')); ui.unmount();
  });
  await test('all-source search keeps successful results when the other source fails', async () => {
    for (const failure of [{ success: false, error: '来源暂不可用' }, new Error('连接超时')]) {
      const ui = await mount('SearchPanel', { searchSeries: async (kw, { source }) => { if (source === 'hongguo') return { success: true, results: [{ series_id: '123', series_title: '仍可查看' }] }; if (failure instanceof Error) throw failure; return failure; } });
      ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render(); ui.button('搜索').props.onClick(); await ui.flush();
      assert.ok(ui.text().includes('仍可查看')); assert.ok(ui.find(n => n.props.role === 'alert'), 'failed source must not be silently omitted');
      assert.ok(ui.text().includes(failure.message || failure.error)); assert.ok(!ui.text().includes('没有找到相关短剧')); ui.unmount();
    }
  });
  await test('all-source search failures are not shown as an empty successful search', async () => {
    const ui = await mount('SearchPanel', { searchSeries: async () => ({ success: false, error: '网络断开' }) });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render(); ui.button('搜索').props.onClick(); await ui.flush();
    assert.ok(ui.find(n => n.props.role === 'alert')); assert.ok(!ui.text().includes('没有找到相关短剧')); ui.unmount();
  });
  await test('load more locks duplicate clicks before a render', async () => {
    const pending = deferred(); let calls = 0;
    const ui = await mount('SearchPanel', {
      searchSeries: async (_kw, { source }) => ({ success: true, results: source === 'hongguo' ? [{ series_id: '1000001', series_title: '首屏' }] : [], channel: 'web', page: 1, hasMore: source === 'hongguo' }),
      searchSeriesMore: () => { calls++; return pending.promise; },
    });
    ui.find(n => n.props['aria-label'] === '搜索短剧名称').props.onChange({ target: { value: '剧名' } }); ui.render();
    await ui.button('搜索').props.onClick(); await ui.flush();
    const click = ui.button('加载更多').props.onClick;
    const first = click(), duplicate = click();
    assert.equal(calls, 1, 'a duplicate click must not issue another request for the same page');
    pending.resolve({ success: true, results: [], page: 2, hasMore: false });
    await Promise.all([first, duplicate]); await ui.flush(); ui.unmount();
  });
  for (const transition of ['keyword', 'source', 'search', 'active']) await test(`load more stale completion preserves the new lock after ${transition}`, async () => {
    const old = deferred(), current = deferred(); let calls = 0;
    const ui = await mount('SearchPanel', {
      searchSeries: async (_kw, { source }) => ({ success: true, results: [{ series_id: `${source}:1`, series_title: '当前首屏' }], channel: 'web', page: 1, hasMore: true }),
      searchSeriesMore: () => { calls++; return calls === 1 ? old.promise : current.promise; },
    });
    const source = () => ui.find(n => n.props['aria-label'] === '短剧来源');
    const input = () => ui.find(n => n.props['aria-label'] === '搜索短剧名称');
    source().props.onChange({ target: { value: 'hongguo' } }); ui.render();
    input().props.onChange({ target: { value: '旧词' } }); ui.render();
    await ui.button('搜索').props.onClick(); await ui.flush();
    const oldTask = ui.button('加载更多').props.onClick(); await ui.flush();
    if (transition === 'keyword') { input().props.onChange({ target: { value: '新词' } }); ui.render(); }
    if (transition === 'source') { source().props.onChange({ target: { value: 'hema' } }); ui.render(); }
    if (transition === 'active') { ui.setProps({ active: false }); ui.setProps({ active: true }); await ui.flush(); }
    else { await ui.button('搜索').props.onClick(); await ui.flush(); }
    const more = ui.button('加载更多');
    assert.ok(more && !more.props.disabled, 'returning to the page must allow a fresh paging request');
    const currentTask = more.props.onClick(); await ui.flush();
    old.resolve({ success: true, results: [{ series_id: '9999999', series_title: '过期第二页' }], channel: 'web', page: 2, hasMore: false });
    await oldTask; await ui.flush();
    assert.ok(ui.button('加载中…')?.props.disabled, 'an obsolete completion cannot unlock the current request');
    assert.ok(!ui.text().includes('过期第二页'), 'cancelled paging must not append its results');
    current.resolve({ success: true, results: [{ series_id: '8888888', series_title: '当前第二页' }], channel: 'web', page: 2, hasMore: false });
    await currentTask; await ui.flush();
    assert.ok(ui.text().includes('当前第二页')); ui.unmount();
  });
  await test('load more deadline keeps completed sources and retries only the unfinished page', async () => {
    const old = deferred(), retry = deferred(), calls = [];
    const ui = await mount('SearchPanel', {
      searchSeries: async (_kw, { source }) => ({ success: true, results: source === 'xifan' ? [] : [{ series_id: `${source}:1`, series_title: `${source}首屏` }], channel: 'web', page: 1, cursor: { page: 1 }, hasMore: source !== 'xifan' }),
      searchSeriesMore: (_kw, options) => {
        calls.push(options);
        if (options.source === 'hongguo') return Promise.resolve({ success: true, results: [{ series_id: '1000002', series_title: '已完成第二页' }], channel: 'web', page: 2, hasMore: false });
        return calls.filter(call => call.source === 'hema').length === 1 ? old.promise : retry.promise;
      },
    });
    ui.find(n => n.props['aria-label'] === '搜索短剧名称').props.onChange({ target: { value: '剧名' } }); ui.render();
    await ui.button('搜索').props.onClick(); await ui.flush();
    const firstTask = ui.button('加载更多').props.onClick(); await ui.flush();
    ui.advanceTimers(25000); await ui.flush();
    assert.ok(ui.text().includes('已完成第二页'), 'one hanging source must not discard a completed page');
    assert.ok(ui.text().includes('河马短剧') && ui.text().includes('超时'));
    assert.ok(!ui.button('加载更多').props.disabled, 'the deadline must release its own request lock');
    const nextTask = ui.button('加载更多').props.onClick(); await ui.flush();
    assert.equal(calls.length, 3, 'a completed source must not be requested again');
    assert.equal(calls[2].source, 'hema'); assert.equal(calls[2].page, 2); assert.equal(calls[2].cursor.page, 1);
    old.resolve({ success: true, results: [{ series_id: 'hema:8', series_title: '超时迟到页' }], channel: 'web', page: 2, hasMore: false });
    await firstTask; await ui.flush();
    assert.ok(ui.button('加载中…')?.props.disabled); assert.ok(!ui.text().includes('超时迟到页'));
    retry.resolve({ success: true, results: [{ series_id: 'hema:2', series_title: '重试第二页' }], channel: 'web', page: 2, hasMore: false });
    await nextTask; await ui.flush();
    assert.ok(ui.text().includes('已完成第二页') && ui.text().includes('重试第二页'));
    assert.equal(ui.button('加载更多'), undefined); ui.unmount();
  });
  await test('load more follows the first-page channel and merges results', async () => {
    const calls = [];
    const ui = await mount('SearchPanel', {
      searchSeries: async (_kw, { source }) => source === 'hongguo'
        ? { success: true, results: [{ series_id: '1000001', series_title: '第一部' }], channel: 'web', page: 1, hasMore: true, cursor: { page: 1, nextPage: 2 } }
        : { success: true, results: [] },
      searchSeriesMore: async (_kw, options) => {
        calls.push(options);
        return { success: true, results: [{ series_id: '1000002', series_title: '第二部' }], channel: 'web', page: 2, hasMore: false, cursor: { page: 2, nextPage: null } };
      },
    });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '连载剧' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('第一部'));
    await ui.button('加载更多').props.onClick(); await ui.flush();
    assert.equal(calls[0].source, 'hongguo');
    assert.equal(calls[0].channel, 'web');
    assert.equal(calls[0].page, 2);
    assert.equal(calls[0].cursor.page, 1);
    assert.equal(calls[0].cursor.nextPage, 2);
    assert.ok(ui.text().includes('第二部'), 'the second page must be merged into the list');
    assert.equal(ui.button('加载更多'), undefined, 'the button must disappear when no source has more');
    ui.unmount();
  });
  await test('empty hongguo results open the source page for the searched keyword', async () => {
    const opened = [];
    const ui = await mount('SearchPanel', {
      searchSeries: async () => ({ success: true, results: [] }),
      searchWindowShow: async (...args) => { opened.push(args); return { success: true }; },
    });
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'hongguo' } }); ui.render();
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '谁说 纨绔' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush();
    await ui.button('打开来源页面').props.onClick(); await ui.flush();
    assert.deepEqual(opened[0], [true, `https://hongguoduanju.com/search/${encodeURIComponent('谁说 纨绔')}`]);
    ui.unmount();
  });
  await test('a search timeout still keeps results from sources that already finished', async () => {
    const pending = deferred();
    const ui = await mount('SearchPanel', { searchSeries: (kw, options) => options.source === 'hongguo'
      ? pending.promise
      : Promise.resolve({ success: true, results: [{ series_id: 'X', series_title: '先返回的剧' }] }) });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush(); await ui.flush();
    assert.ok(ui.text().includes('先返回的剧'), 'a fast source must render before a slow source finishes');
    ui.advanceTimers(26000); await ui.flush();
    assert.ok(ui.text().includes('先返回的剧'), 'completed sources must stay visible after another source times out');
    assert.ok(ui.text().includes('未返回结果'), 'the unfinished source must be named');
    assert.ok(ui.find(n => n.props.role === 'alert'), 'the timeout must be announced');
    pending.resolve({ success: true, results: [] }); await ui.flush(); ui.unmount();
  });
  await test('a failed progressive search pick stops loading and permits the same search again', async () => {
    const slow = deferred(); let calls = 0;
    const ui = await mount('SearchPanel', {
      searchSeries: (_kw, options) => ++calls === 1 && options.source === 'hongguo'
        ? slow.promise
        : Promise.resolve({ success: true, results: [{ series_id: options.source + ':1', series_title: '先返回的剧' }] }),
      searchResolve: async () => ({ success: false, error: '详情解析失败示例' }),
    });
    await ui.flush();
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush();
    const card = ui.find(n => n.props.className?.startsWith('search-card '));
    assert.ok(card, 'completed sources must be selectable while another source is pending');
    await card.props.onClick(); await ui.flush();
    assert.ok(ui.text().includes('详情解析失败示例'));
    assert.equal(ui.button('搜索').props.disabled, false, 'a failed detail pick must leave search enabled');
    ui.advanceTimers(26000); await ui.flush();
    assert.ok(!ui.text().includes('正在寻找相关短剧'));
    ui.button('搜索').props.onClick(); await ui.flush();
    assert.equal(calls, 6, 'the same keyword must start a new search even while an old source is pending');
    slow.resolve({ success: true, results: [{ series_id: 'old', series_title: '过期结果' }] }); await ui.flush();
    assert.ok(!ui.text().includes('过期结果'));
    assert.equal(ui.button('搜索').props.disabled, false);
    ui.unmount();
  });

  await test('a stuck all-source search stops spinning after the safety timeout', async () => {
    const pending = deferred();
    const ui = await mount('SearchPanel', { searchSeries: () => pending.promise });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render();
    ui.button('搜索').props.onClick(); await ui.flush();
    ui.advanceTimers(26000); await ui.flush();
    assert.ok(ui.text().includes('搜索超时'), 'a stuck search must surface a timeout');
    assert.ok(!ui.text().includes('正在寻找相关短剧'), 'loading copy must stop after the timeout');
    pending.resolve({ success: true, results: [] }); await ui.flush(); ui.unmount();
  });

  await test('xifan search source change ignores late searches and detail picks', async () => {
    const old = deferred(), pick = deferred(), picked = []; const calls = [];
    const ui = await mount('SearchPanel', { searchSeries: (kw, options) => { calls.push(options); return options?.source === 'xifan' ? Promise.resolve({ success: true, results: [{ series_id: 'X', series_title: '西饭搜索' }] }) : old.promise; }, searchResolve: () => pick.promise }, { onSelectSeries: d => picked.push(d) });
    ui.find(n => n.type === 'input').props.onChange({ target: { value: '剧名' } }); ui.render(); ui.button('搜索').props.onClick(); ui.render();
    const source = ui.find(n => n.props['aria-label'] === '短剧来源'); assert.ok(source, 'source selector missing');
    source.props.onChange({ target: { value: 'xifan' } }); ui.render(); ui.button('搜索').props.onClick(); await ui.flush();
    old.resolve({ success: true, results: [{ series_id: 'H', series_title: '旧搜索' }] }); await ui.flush();
    assert.ok(ui.text().includes('西饭搜索')); assert.ok(!ui.text().includes('旧搜索'));
    ui.find(n => n.props.className?.startsWith('search-card ')).props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '短剧来源').props.onChange({ target: { value: 'hongguo' } }); ui.render();
    pick.resolve(ok(detail('X'))); await ui.flush(); assert.equal(picked.length, 0); assert.equal(calls[0].source, 'hongguo'); ui.unmount();
  });
  await test('xifan locked episodes are excluded from every download selection', async () => {
    const data = detail('xifan:test:A'); data.episodes[0].locked = true; let submitted;
    const ui = await mount('HongguoDownload', { hongguoDownloadBatch: async p => { submitted = p; return { success: true, count: p.episodes.length }; } });
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render();
    assert.ok(ui.button('下载选中集数 (1/2)'), 'default must exclude locked');
    for (const label of ['全选', '前 10 集', '前 30 集', '后 30 集']) { ui.button(label).props.onClick(); ui.render(); assert.ok(ui.button('下载选中集数 (1/2)'), label); }
    ui.button('反选').props.onClick(); ui.render(); assert.ok(ui.button('下载选中集数 (0/2)'));
    ui.find(n => n.props['aria-label'] === '选择集数范围').props.onChange({ target: { value: '1-2' } }); ui.render(); ui.button('应用').props.onClick(); ui.render();
    assert.ok(ui.button('下载选中集数 (1/2)')); assert.ok(ui.find(n => n.props.className?.startsWith('episode-card') && n.props.disabled));
    await ui.button('下载选中集数').props.onClick(); assert.equal(submitted.episodes.length, 1); assert.equal(submitted.episodes[0].vid_index, 2); ui.unmount();
  });
  const textExportFixture = async (api = {}, seriesId = '7503745441910017049') => {
    let listener, unsubscribed = false;
    const requests = [], saved = [];
    const ui = await mount('HongguoDownload', {
      getSettings: async () => ({ export_text: { comments: true } }),
      saveSettings: async settings => { saved.push(settings); return { success: true }; },
      hongguoDownloadBatch: async payload => { requests.push(payload); return { success: true, count: 2, exportRequested: true, requestId: payload.requestId }; },
      onTextExportDone: cb => { listener = cb; return () => { unsubscribed = true; }; },
      ...api,
    });
    await ui.flush();
    const select = id => { ui.find(n => n.props.onSelectSeries).props.onSelectSeries(detail(id)); ui.render(); };
    select(seriesId);
    return { ui, requests, saved, select, unsubscribed: () => unsubscribed,
      emit: (request, result = {}) => { assert.equal(typeof listener, 'function', 'must subscribe to text export results'); listener({ requestId: request.requestId, seriesId: request.seriesId, kinds: request.export, comments: { ok: 2, fail: 0, skipped: 0, partial: 0 }, ...result }); ui.render(); },
      check: (label, checked) => { const box = ui.find(n => n.props.type === 'checkbox' && n.props['aria-label'] === label); assert.ok(box, `missing ${label} export checkbox`); box.props.onChange({ target: { checked } }); ui.render(); },
    };
  };
  await test('HongguoDownload text export completion before response stays completed', async () => {
    const pending = deferred(); let request;
    const f = await textExportFixture({ hongguoDownloadBatch: payload => { request = payload; return pending.promise; } });
    const submit = f.ui.button('下载选中集数').props.onClick(); f.ui.render();
    assert.match(request.requestId || '', /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i, 'each submission needs a UUID');
    assert.ok(f.ui.text().includes('正在后台导出'), 'pending must be visible before the response');
    f.emit(request); assert.ok(f.ui.text().includes('评论 2'));
    pending.resolve({ success: true, count: 2, exportRequested: true, requestId: request.requestId }); await submit; await f.ui.flush();
    assert.ok(f.ui.text().includes('评论 2')); assert.ok(!f.ui.text().includes('正在后台导出'));
    assert.equal(f.saved[0]?.export_text.comments, true); f.ui.unmount(); assert.equal(f.unsubscribed(), true);
  });
  await test('HongguoDownload text export snapshot keeps failures and partial after checkbox changes', async () => {
    const f = await textExportFixture();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    f.check('评论', false); f.check('弹幕', true);
    f.emit(f.requests[0], { comments: { ok: 1, fail: 1, skipped: 0, partial: 1 }, danmaku: { ok: 0, fail: 0, skipped: 0, partial: 0 } });
    assert.ok(f.ui.text().includes('评论 1')); assert.ok(f.ui.text().includes('失败1')); assert.ok(f.ui.text().includes('部分1'));
    assert.ok(!f.ui.text().includes('弹幕 0')); f.ui.unmount();
  });
  await test('HongguoDownload text export distinguishes empty files from actual content', async () => {
    const f = await textExportFixture({ getSettings: async () => ({ export_text: { danmaku: true } }) });
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    f.emit(f.requests[0], { danmaku: { ok: 2, fail: 0, skipped: 0, partial: 0, items: 0, empty: 2 } });
    assert.ok(f.ui.text().includes('0 条'));
    assert.ok(f.ui.text().includes('空数据2份'));
    f.ui.unmount();
  });
  await test('HongguoDownload text export ignores older requestId for the same series', async () => {
    const f = await textExportFixture();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    assert.ok(f.requests[0].requestId); assert.notEqual(f.requests[0].requestId, f.requests[1].requestId);
    f.emit(f.requests[0], { failed: true, error: '旧任务失败' });
    assert.ok(f.ui.text().includes('正在后台导出')); assert.ok(!f.ui.text().includes('旧任务失败'));
    f.emit(f.requests[1]); assert.ok(f.ui.text().includes('评论 2'));
    f.emit(f.requests[0], { failed: true, error: '旧任务失败' }); assert.ok(!f.ui.text().includes('旧任务失败')); f.ui.unmount();
  });
  await test('HongguoDownload text export labels source unavailable separately from empty and failure', async () => {
    const f = await textExportFixture();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    f.emit(f.requests[0], { comments: { ok: 0, fail: 0, skipped: 0, partial: 0, items: 0, empty: 0, unavailable: 2 } });
    const note = f.ui.find(n => n.props.className === 'batch-export-note' && n.props.role === 'status').children.join('');
    assert.ok(note.includes('来源未开放2集'));
    assert.ok(!note.includes('空数据'));
    assert.ok(!note.includes('失败'));
    f.ui.unmount();
  });
  await test('HongguoDownload text export ignores late results after changing series', async () => {
    const f = await textExportFixture();
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    f.select('7503745441910017050'); f.emit(f.requests[0], { failed: true, error: '前剧失败' });
    assert.ok(!f.ui.text().includes('前剧失败')); assert.ok(!f.ui.text().includes('正在后台导出'));
    f.select(f.requests[0].seriesId); f.emit(f.requests[0]); assert.ok(!f.ui.text().includes('评论 2')); f.ui.unmount();
  });
  await test('HongguoDownload text export keeps unsent choices across active changes and refreshes quality', async () => {
    let quality = 'auto';
    const f = await textExportFixture({ getSettings: async () => ({ download_quality: quality, export_text: { comments: true } }) });
    f.check('评论', false); f.check('剧评', true);
    f.ui.setProps({ active: false }); quality = '720p'; f.ui.setProps({ active: true }); await f.ui.flush();
    assert.equal(f.ui.find(n => n.props['aria-label'] === '评论').props.checked, false);
    assert.equal(f.ui.find(n => n.props['aria-label'] === '剧评').props.checked, true);
    assert.equal(f.ui.find(n => n.type === 'select' && n.props['aria-describedby'] === 'batch-quality-hint').props.value, '720p'); f.ui.unmount();
  });
  await test('HongguoDownload text export is hidden and disabled for non Hongguo sources', async () => {
    const f = await textExportFixture({}, 'xifan:test:A');
    assert.ok(!f.ui.find(n => n.props.type === 'checkbox' && n.props['aria-label'] === '评论'));
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    assert.deepEqual(JSON.parse(JSON.stringify(f.requests[0].export)), { danmaku: false, comments: false, reviews: false });
    assert.ok(!f.ui.text().includes('正在后台导出')); f.ui.unmount();
  });
  for (const rejected of [false, true]) await test(`HongguoDownload text export preference save ${rejected ? 'rejection' : 'failure'} does not claim video failure`, async () => {
    const f = await textExportFixture({ saveSettings: async () => { if (rejected) throw new Error('磁盘不可写'); return { success: false, error: '磁盘不可写' }; } });
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    assert.ok(f.ui.text().includes('已成功将 2 集提交')); assert.ok(f.ui.text().includes('导出选项未保存')); assert.ok(f.ui.text().includes('磁盘不可写'));
    assert.ok(!f.ui.text().includes('提交下载异常')); f.emit(f.requests[0]); assert.ok(f.ui.text().includes('评论 2')); f.ui.unmount();
  });
  await test('HongguoDownload text export failed submission clears pending and does not save preferences', async () => {
    const f = await textExportFixture({ hongguoDownloadBatch: async () => ({ success: false, error: '无法加入队列' }) });
    await f.ui.button('下载选中集数').props.onClick(); await f.ui.flush();
    assert.ok(f.ui.text().includes('无法加入队列')); assert.ok(!f.ui.text().includes('正在后台导出')); assert.equal(f.saved.length, 0); f.ui.unmount();
  });
  await test('xifan browse locks selection and starts the first unlocked episode', async () => {
    const data = detail('X'); data.episodes[0].locked = true; let played, submitted;
    const ui = await mount('Browse', { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'X', series_title: 'X' }] }), searchResolve: async () => ok(data), getSeriesEpisodes: async () => ok(data), playSeries: async p => { played = p; return { success: false }; }, hongguoDownloadBatch: async p => { submitted = p; return { success: false }; } });
    await ui.flush(); ui.find(n => n.props.className === 'browse-card').props.onClick(); await ui.flush();
    assert.ok(ui.button('下载选中 (1)')); ui.button('全选').props.onClick(); ui.render(); assert.ok(ui.button('下载选中 (1)'));
    ui.find(n => n.props['aria-label'] === '选择集数范围').props.onChange({ target: { value: '1-2' } }); ui.render(); ui.button('应用').props.onClick(); ui.render(); assert.ok(ui.button('下载选中 (1)'));
    await ui.button('立即播放').props.onClick(); assert.equal(played.vidIndex, 2);
    await ui.button('下载选中').props.onClick(); assert.equal(submitted.episodes.length, 1); assert.equal(submitted.episodes[0].vid_index, 2); ui.unmount();
  });
  await test('xifan player skips locked episodes in auto next and download missing', async () => {
    const data = detail('X'); data.total = 3; data.episodes.push(episode(3)); data.episodes[1].locked = true;
    const requested = [], downloaded = [];
    const ui = await mount('Player', { getSeriesList: async () => [{ series_id: 'X' }], getSeriesEpisodes: async () => ok(data), getPlaybackPosition: async () => null, prepareOnlinePlay: async p => { requested.push(p); return { success: true, url: `hongguo-stream://${p.vidIndex}` }; }, downloadSingleEpisode: async (sid, n) => { downloaded.push(n); return { success: true, count: 1 }; } }, { target: { seriesId: 'X', vidIndex: 1, ts: 1 } });
    await ui.flush(); const controls = ui.find(n => n.props.onEpisodeChange);
    assert.equal(controls.props.episodes.find(episode => episode.vid_index === 2).locked, true);
    controls.props.onEpisodeChange(2); await ui.flush(); assert.equal(requested.length, 1, 'handler must also guard locked');
    ui.find(n => n.type === 'video').props.onEnded(); await ui.flush(); assert.equal(requested.at(-1).vidIndex, 3);
    await ui.button('下载未完成集').props.onClick(); assert.deepEqual(downloaded, [1, 3]); ui.unmount();
  });
  await test('xifan merge progress retains completed episode count', async () => {
    let update;
    const ui = await mount('DownloadManager', { getDownloadTasks: async () => [], getSeriesList: async () => [], getMergeTasks: async () => [{ id: 'm', seriesTitle: '合并', total: 72, done: 0, progress: 0, status: 'running' }], onMergeProgress: fn => { update = fn; return () => {}; } });
    await ui.flush(); update({ id: 'm', progress: 35, done: 24 }); ui.advanceTimers(200); ui.render(); assert.ok(ui.text().includes('24/72 集')); ui.unmount();
  });
  await test('app navigation keeps visited pages and marks background pages inactive', async () => {
    const ui = await mount('../App', { getAppInfo: async () => ({ platform: 'darwin' }) });
    await ui.flush(); ui.button('设置').props.onClick(); ui.render();
    assert.ok(ui.find(n => n.props['data-page'] === 'browse')?.props.hidden, 'browse must remain mounted but hidden');
    assert.equal(ui.find(n => n.props['data-page'] === 'settings')?.props.hidden, false);
    ui.button('播放器').props.onClick(); ui.render(); ui.button('发现短剧').props.onClick(); ui.render();
    const player = ui.find(n => n.props['data-page'] === 'player');
    assert.ok(player?.props.hidden, 'visited player must be retained');
    assert.equal(player.children[0]?.props.active, false, 'hidden player must receive inactive state');
    assert.equal(ui.nodes().filter(n => n.props['data-page'] === 'browse').length, 1);
    ui.unmount();
  });
  await test('app ordinary navigation preserves the last playback target', async () => {
    let navigate;
    const ui = await mount('../App', { getAppInfo: async () => ({ platform: 'darwin' }), onNavigate: fn => { navigate = fn; return () => {}; } });
    await ui.flush(); navigate({ page: 'player', payload: { seriesId: 'A', vidIndex: 2 } }); ui.render();
    const player = () => ui.find(n => n.props['data-page'] === 'player').children[0];
    const target = player().props.target;
    assert.equal(target.seriesId, 'A'); assert.equal(target.vidIndex, 2);
    ui.button('下载管理').props.onClick(); ui.render();
    assert.equal(player().props.target, target, 'background navigation must not reset playback initialization');
    ui.button('播放器').props.onClick(); ui.render();
    assert.equal(player().props.target, target, 'returning must keep the same playback target');
    ui.unmount();
  });
  await test('download keeps its search panel mounted while selecting episodes', async () => {
    const ui = await mount('HongguoDownload', {});
    ui.find(n => n.props.onSelectSeries).props.onSelectSeries(detail('A')); ui.render();
    assert.ok(ui.find(n => n.props.onSelectSeries), 'search results must survive selecting a series');
    ui.button('搜索剧集').props.onClick(); ui.render();
    assert.ok(ui.button('下载选中集数 (2/2)'), 'episode selection must survive returning to search');
    ui.unmount();
  });
  await test('search keyboard ignores IME confirmation and duplicate Enter', async () => {
    const pending = deferred(); let calls = 0;
    const ui = await mount('SearchPanel', { searchSeries: () => { calls++; return pending.promise; } });
    const input = () => ui.find(n => n.props['aria-label'] === '搜索短剧名称');
    input().props.onChange({ target: { value: '短剧' } }); ui.render();
    input().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault() {} });
    assert.equal(calls, 0, 'confirming an IME candidate must not search');
    input().props.onKeyDown({ key: 'Enter', preventDefault() {} });
    input().props.onKeyDown({ key: 'Enter', preventDefault() {} }); ui.render();
    input().props.onKeyDown({ key: 'Enter', preventDefault() {} });
    assert.equal(calls, 3, 'same pending all-source search must call each source only once');
    pending.resolve({ success: true, results: [] }); await ui.flush(); ui.unmount();
  });
  await test('resolve keyboard ignores IME confirmation and duplicate Enter', async () => {
    const pending = deferred(); let calls = 0;
    const ui = await mount('HongguoDownload', { hongguoResolve: () => { calls++; return pending.promise; } });
    ui.button('粘贴链接').props.onClick(); ui.render();
    const input = () => ui.find(n => n.props['aria-label'] === '短剧分享链接或剧集 ID');
    input().props.onChange({ target: { value: 'A' } }); ui.render();
    input().props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault() {} });
    assert.equal(calls, 0);
    input().props.onKeyDown({ key: 'Enter', preventDefault() {} }); input().props.onKeyDown({ key: 'Enter', preventDefault() {} });
    assert.equal(calls, 1); pending.resolve(ok(detail('A'))); await ui.flush(); ui.unmount();
  });
  for (const file of ['HongguoDownload', 'Browse']) await test(`${file} range accepts Chinese separators and rejects partial numbers without changing selection`, async () => {
    const data = detail('range'); data.total = 3; data.episodes.push(episode(3));
    const ui = await mount(file, { getSeriesList: async () => [], browseCategories: async () => [], browseList: async () => ({ success: true, results: [{ series_id: 'range', series_title: 'range' }] }), searchResolve: async () => ok(data), getSeriesEpisodes: async () => ok(data) });
    if (file === 'Browse') { await ui.flush(); ui.find(n => n.props.className === 'browse-card').props.onClick(); await ui.flush(); }
    else { ui.find(n => n.props.onSelectSeries).props.onSelectSeries(data); ui.render(); }
    const input = () => ui.find(n => n.props['aria-label'] === '选择集数范围');
    input().props.onChange({ target: { value: '1，3' } }); ui.render(); ui.button('应用').props.onClick(); ui.render();
    const selected = () => ui.nodes().filter(n => n.props['aria-pressed'] === true && /episode-card|ep-chip/.test(n.props.className || '')).length;
    assert.equal(selected(), 2, 'Chinese commas must select both episodes');
    input().props.onChange({ target: { value: '2oops' } }); ui.render(); ui.button('应用').props.onClick(); ui.render();
    assert.equal(selected(), 2, 'invalid input must preserve selection');
    assert.ok(ui.find(n => n.props.role === 'alert'), 'invalid range needs visible feedback'); ui.unmount();
  });
  await test('proxy test ignores results after the draft changes or closes', async () => {
    const pending = deferred();
    const ui = await mount('Settings', { getSettings: async () => ({ proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: 7890 }), testProxy: () => pending.promise });
    await ui.flush(); ui.button('配置代理').props.onClick(); ui.render(); ui.button('测试连接').props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '代理端口').props.onChange({ target: { value: '7891' } }); ui.render();
    pending.resolve({ success: true, message: 'OLD_CONFIG_OK' }); await ui.flush();
    assert.ok(!ui.text().includes('OLD_CONFIG_OK'), 'old test result must not describe the edited draft'); ui.unmount();
  });
  await test('proxy password save and clear refresh the UI without replaying credentials', async () => {
    let stored = { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: 7890, proxy_username: 'test-user', proxy_password: '' };
    const submitted = [];
    const ui = await mount('Settings', {
      getSettings: async () => {
        const { proxy_password, clear_proxy_password, ...visible } = stored;
        return { ...visible, proxy_password_set: !!proxy_password };
      },
      saveSettings: async next => {
        submitted.push({ ...next });
        stored = { ...stored, ...next, proxy_password: next.clear_proxy_password ? '' : next.proxy_password || stored.proxy_password };
        return { success: true };
      },
    });
    await ui.flush();
    ui.button('配置代理').props.onClick(); ui.render();
    const password = () => ui.find(n => n.props['aria-label'] === '代理密码');
    password().props.onChange({ target: { value: 'fixture-password' } }); ui.render();
    await ui.button('保存并生效').props.onClick(); await ui.flush();
    assert.equal(stored.proxy_password, 'fixture-password');
    assert.equal(ui.find(n => n.props.role === 'dialog'), undefined);
    ui.button('配置代理').props.onClick(); ui.render();
    assert.equal(password().props.value, '');
    assert.equal(password().props.placeholder, '已保存，留空表示不修改');
    assert.ok(ui.button('清除已保存密码'), 'first password save must immediately enable clearing');
    ui.button('取消').props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/fixture-downloads' } }); ui.render();
    await ui.find(n => n.props['aria-label'] === '下载目录').props.onBlur(); await ui.flush();
    assert.equal(Object.hasOwn(submitted.at(-1), 'proxy_password'), false, 'ordinary save must not replay the password');
    ui.button('配置代理').props.onClick(); ui.render();
    ui.button('清除已保存密码').props.onClick(); ui.render();
    await ui.button('保存并生效').props.onClick(); await ui.flush();
    assert.equal(stored.proxy_password, '');
    ui.button('配置代理').props.onClick(); ui.render();
    assert.equal(password().props.placeholder, '密码');
    assert.equal(ui.button('清除已保存密码'), undefined, 'cleared password must not appear saved');
    ui.button('取消').props.onClick(); ui.render();
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/fixture-downloads-next' } }); ui.render();
    await ui.find(n => n.props['aria-label'] === '下载目录').props.onBlur(); await ui.flush();
    assert.equal(Object.hasOwn(submitted.at(-1), 'proxy_password'), false);
    assert.equal(Object.hasOwn(submitted.at(-1), 'clear_proxy_password'), false);
    assert.equal(stored.proxy_password, '');
    ui.unmount();
  });
  await test('settings failed save reports the reason and retains the draft', async () => {
    const ui = await mount('Settings', { getSettings: async () => ({ root: '/old' }), saveSettings: async () => ({ success: false, error: '磁盘空间不足' }) });
    await ui.flush();
    const input = ui.find(n => n.props['aria-label'] === '下载目录');
    input.props.onChange({ target: { value: '/new' } }); ui.render();
    await ui.find(n => n.props['aria-label'] === '下载目录').props.onBlur(); await ui.flush();
    assert.ok(ui.text().includes('磁盘空间不足')); assert.equal(ui.find(n => n.props['aria-label'] === '下载目录').props.value, '/new');
    assert.ok(!ui.text().includes('已自动保存')); ui.unmount();
  });
  await test('settings reactivation reflects playback switches while keeping the draft', async () => {
    let stored = { root: '/old', auto_delete_watched: false, cache_next_episode: false, compat_mode: false };
    const ui = await mount('Settings', { getSettings: async () => ({ ...stored }) });
    await ui.flush();
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/new' } }); ui.render();
    ui.setProps({ active: false });
    stored = { ...stored, auto_delete_watched: true, cache_next_episode: true, compat_mode: true };
    ui.setProps({ active: true }); await ui.flush();
    const label = text => ui.find(n => n.type === 'label' && n.children.some(child => child?.props?.className === 'proxy-switch-text' && child.children[0] === text));
    for (const [text, key] of [['看完自动删除', 'auto_delete_watched'], ['缓存后续 2 集', 'cache_next_episode'], ['自动兼容模式', 'compat_mode']]) {
      const control = label(text);
      assert.ok(control, text);
      assert.equal(control.children.find(n => n?.type === 'input').props.checked, stored[key], `${text} must reflect the latest playback setting`);
    }
    assert.equal(ui.find(n => n.props['aria-label'] === '下载目录').props.value, '/new', 'refreshing must keep the unsaved draft');
    ui.unmount();
  });
  await test('settings retained drafts preserve newer playback options and retry explicit edits', async () => {
    let stored = { root: '/old', auto_delete_watched: true, cache_next_episode: true, compat_mode: true };
    let fail = true;
    const submitted = [];
    const ui = await mount('Settings', {
      getSettings: async () => ({ ...stored }),
      saveSettings: async next => {
        submitted.push({ ...next });
        if (fail) return { success: false, error: '磁盘空间不足' };
        stored = { ...stored, ...next };
        return { success: true };
      },
    });
    await ui.flush();
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/new' } }); ui.render();
    ui.setProps({ active: false });
    stored = { ...stored, auto_delete_watched: false, cache_next_episode: false, compat_mode: false };
    ui.setProps({ active: true }); await ui.flush();
    await ui.find(n => n.props['aria-label'] === '下载目录').props.onBlur(); await ui.flush();
    assert.equal(Object.hasOwn(submitted.at(-1), 'auto_delete_watched'), false, 'unrelated save must not resubmit stale auto-delete');
    assert.equal(ui.find(n => n.props['aria-label'] === '下载目录').props.value, '/new', 'failed save retains draft');
    fail = false;
    await ui.button('重试保存').props.onClick(); await ui.flush();
    assert.equal(stored.root, '/new');
    for (const key of ['auto_delete_watched', 'cache_next_episode', 'compat_mode']) assert.equal(stored[key], false, `preserve latest ${key}`);
    const autoDelete = ui.find(n => n.type === 'label' && n.children.some(child => child?.props?.className === 'proxy-switch-text' && child.children[0] === '看完自动删除'));
    await autoDelete.children.find(n => n?.type === 'input').props.onChange({ target: { checked: true } }); await ui.flush();
    assert.equal(stored.auto_delete_watched, false, 'the checkbox alone must not enable automatic deletion');
    await ui.button('开启自动删除').props.onClick(); await ui.flush();
    assert.equal(stored.auto_delete_watched, true, 'confirmed edit must apply immediately');
    stored.auto_delete_watched = false;
    ui.find(n => n.props['aria-label'] === '下载目录').props.onChange({ target: { value: '/next' } }); ui.render();
    await ui.find(n => n.props['aria-label'] === '下载目录').props.onBlur(); await ui.flush();
    assert.equal(stored.auto_delete_watched, false, 'successful save clears the earlier edit intent');
    ui.unmount();
  });
  process.exitCode = failures ? 1 : 0;
})();
