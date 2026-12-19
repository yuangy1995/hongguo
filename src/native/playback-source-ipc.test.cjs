const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { safeErrorText } = require('./error-text');
const playbackSourceOrder = require('./source-order');

const main = fs.readFileSync(require.resolve('../../main.js'), 'utf8');
const start = main.indexOf("ipcMain.handle('get-playback-source-order'");
const end = main.indexOf('async function saveSettings(', start);
assert.ok(start >= 0 && end > start);

test('desktop source settings retain existing providers, persist opt-in and roll back a failed save', async () => {
  const handlers = new Map();
  let current = { playback_source_order: ['sdk', 'openhongguo', 'web', 'app'], app_icon: 'ruby-glass' };
  const store = { saveSettings(value) { current = value; } };
  vm.runInNewContext(main.slice(start, end), {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    getCurrentSettings: () => current, enqueueSettingsMutation: fn => fn(),
    sdkPlaybackAvailable: () => true, playbackSourceOrder, store,
  });
  const read = handlers.get('get-playback-source-order');
  const write = value => handlers.get('set-playback-source-order')(null, value);
  try {
    playbackSourceOrder.setSourceOrder(current.playback_source_order);
    assert.deepEqual(read().disabled, ['app_race']);
    assert.equal((await write(current.playback_source_order)).success, true);
    assert.deepEqual(current.playback_disabled_sources, ['app_race']);
    const enabled = ['app_race', ...current.playback_source_order.filter(id => id !== 'app_race')];
    assert.equal((await write({ order: enabled, disabled: [] })).success, true);
    assert.deepEqual(read().order, enabled);
    assert.deepEqual(read().disabled, []);
    assert.equal(current.app_icon, 'ruby-glass');
    store.saveSettings = () => { throw new Error('disk full'); };
    assert.equal((await write({ disabled: ['sdk'] })).success, false);
    assert.deepEqual(read().disabled, []);
  } finally {
    playbackSourceOrder.setSourceOrder(undefined);
    playbackSourceOrder.setDisabledSources(undefined);
  }
});

test('source diagnosis skips locked episodes, isolates the requested source and returns no media URL', async () => {
  const handlers = new Map();
  let requests = 0;
  let fail = false;
  vm.runInNewContext(main.slice(start, end), {
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    playbackSourceOrder, safeErrorText, proxyStartupFallback: false,
    require: () => ({ browseList: async () => ({ results: [{ series_id: '12345' }] }) }),
    hongguo: {
      fetchEpisodeList: async () => ({ episodes: [{ vid: '1', locked: true }, { vid: '2' }] }),
      fetchPlayUrlSingle: async (vid, sid, options) => {
        requests++;
        assert.equal(vid, '2');
        assert.equal(sid, '12345');
        assert.deepEqual([...options.sourceOrder], ['sdk']);
        assert.equal(options.strictSourceOrder, true);
        if (fail) throw new Error('offline');
        return { url: 'https://example.invalid/media', width: 720, height: 1280 };
      },
    },
  });
  const diagnose = id => handlers.get('test-playback-source')(null, id);
  assert.equal((await diagnose('unlisted')).success, false);
  const result = await diagnose('sdk');
  assert.equal(result.ok, true);
  assert.equal(result.quality, '720P');
  assert.equal('url' in result, false);
  fail = true;
  assert.equal((await diagnose('sdk')).error, 'offline');
  assert.equal(requests, 2);
});
