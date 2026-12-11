// NAS export checks use disposable folders and byte fixtures; no playback or user data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
let nas = {};
try { nas = require('../src/native/nas-export'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
const seriesId = '7691228619774905368';
const series = { series_id: seriesId, series_title: '示例剧第二季', cover: 'https://example.invalid/poster',
  episodes: [1, 2].map(index => ({ vid: `769124936409782991${index}`, vid_index: index, title: `第${index}集` })) };
const metadataFetcher = async () => ({ success: true, description: '剧情 <简介> & 人物', cover: series.cover });
const posterFetcher = async () => Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
function temp(t) { const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-nas-'))); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; }
const prepare = root => nas.prepareNasExport({ root, folderName: '示例剧-identity', series }, { metadataFetcher, posterFetcher });

test('public metadata uses the matching source introduction and cover', () => {
  const { parsePublicDetails } = require('../src/native/public-details');
  const html = `<script>window._ROUTER_DATA = ${JSON.stringify({ loaderData: { detail_page: { isSuccess: true,
    seriesDetail: { series_id: seriesId, series_intro: '真实来源简介', series_cover: 'https://example.invalid/cover.jpg' } } } })}</script>`;
  const metadata = parsePublicDetails(html, seriesId);
  assert.equal(metadata.description, '真实来源简介');
  assert.equal(metadata.cover, 'https://example.invalid/cover.jpg');
  assert.throws(() => parsePublicDetails(html, '7691228619774905369'), /不匹配/);
});

test('NAS writes actual-format poster, readable introduction and escaped NFO; supplements missing files', async t => {
  assert.equal(typeof nas.prepareNasExport, 'function', 'NAS export is not implemented');
  const root = temp(t), { destination, warnings } = await prepare(root);
  assert.equal(destination.directory, root, 'the selected directory must be the actual save directory');
  assert.equal(warnings.length, 0);
  assert.equal(destination.season, 2);
  assert.equal(fs.readFileSync(path.join(destination.directory, 'poster.jpg'))[0], 0xff);
  assert.match(fs.readFileSync(path.join(destination.directory, '简介.txt'), 'utf8'), /剧情 <简介> & 人物/);
  assert.match(fs.readFileSync(path.join(destination.directory, 'tvshow.nfo'), 'utf8'), /剧情 &lt;简介&gt; &amp; 人物/);
  const editedNfo = fs.readFileSync(path.join(destination.directory, 'tvshow.nfo'), 'utf8').replace('</tvshow>', '<tag>user edited</tag></tvshow>');
  fs.writeFileSync(path.join(destination.directory, 'tvshow.nfo'), editedNfo);
  fs.unlinkSync(path.join(destination.directory, 'poster.jpg'));
  await prepare(root);
  assert.equal(fs.readFileSync(path.join(destination.directory, 'tvshow.nfo'), 'utf8'), editedNfo);
  assert.ok(fs.existsSync(path.join(destination.directory, 'poster.jpg')));
});

test('NAS copies with season/episode numbering, reuses identical files and preserves conflicts', async t => {
  const root = temp(t), { destination } = await prepare(root), ep = series.episodes[0];
  const source = path.join(root, 'source.mp4'); fs.writeFileSync(source, Buffer.alloc(120000, 7));
  const task = { savePath: source, hongguoInfo: { ...ep, series_id: seriesId } };
  const result = await nas.copyNasEpisode(task, destination);
  assert.match(result.path, /S02E001\.mp4$/);
  assert.equal(path.dirname(result.path), root, 'video and metadata must share the selected directory');
  assert.equal(fs.statSync(result.path).size, 120000);
  assert.equal(fs.existsSync(result.path.replace(/\.mp4$/, '.nfo')), false, 'new exports must not create per-episode NFO');
  assert.ok(fs.existsSync(path.join(root, '.hongguo-nas.json')), 'new exports must record identity in the hidden index');
  assert.equal((await nas.inspectNasEpisode(destination, ep)).status, 'existing');
  assert.equal((await nas.copyNasEpisode(task, destination)).copied, false);
  fs.writeFileSync(result.path, Buffer.alloc(120000, 9));
  await assert.rejects(() => nas.copyNasEpisode(task, destination), /同名|覆盖/);
  assert.equal(fs.readFileSync(result.path)[0], 9);
  fs.unlinkSync(source);
  assert.ok(fs.existsSync(result.path), 'NAS copy survives local deletion');
  fs.unlinkSync(path.join(root, '.hongguo-nas.json'));
  assert.equal((await nas.inspectNasEpisode(destination, ep)).status, 'conflict');
});

test('NAS refuses an orphan NFO that belongs to another episode', async t => {
  const root = temp(t), { destination } = await prepare(root), ep = series.episodes[0];
  const source = path.join(root, 'source.mp4'); fs.writeFileSync(source, Buffer.alloc(120000, 7));
  const nfo = path.join(root, '示例剧-identity S02E001.nfo');
  fs.writeFileSync(nfo, `<episodedetails><uniqueid type="hongguo" default="true">${series.episodes[1].vid}</uniqueid></episodedetails>`);
  assert.equal((await nas.inspectNasEpisode(destination, ep)).status, 'conflict');
  await assert.rejects(() => nas.copyNasEpisode({ savePath: source, hongguoInfo: { ...ep, series_id: seriesId } }, destination), /身份冲突/);
  assert.equal(fs.existsSync(path.join(root, '示例剧-identity S02E001.mp4')), false);
  assert.match(fs.readFileSync(nfo, 'utf8'), new RegExp(series.episodes[1].vid));
});

test('NAS rejects detached roots, unsafe folder names, symlinks and fake posters', async t => {
  const root = temp(t);
  await assert.rejects(() => nas.prepareNasExport({ root, folderName: '../outside', series }), /目录|路径/);
  const other = temp(t); fs.writeFileSync(path.join(other, 'foreign.nfo'), 'foreign');
  fs.symlinkSync(path.join(other, 'foreign.nfo'), path.join(root, 'tvshow.nfo'));
  await assert.rejects(() => prepare(root), /目录|链接/);
  fs.unlinkSync(path.join(root, 'tvshow.nfo'));
  const { destination } = await prepare(root);
  fs.renameSync(root, `${root}-detached`); t.after(() => fs.rmSync(`${root}-detached`, { recursive: true, force: true }));
  await assert.rejects(() => nas.inspectNasEpisode(destination, series.episodes[0]), /NAS|目录/);
  assert.equal(fs.existsSync(root), false, 'must not recreate an unmounted root');
  const blank = temp(t);
  const result = await nas.prepareNasExport({ root: blank, folderName: 'blank', series }, {
    metadataFetcher: async () => ({ success: false }), posterFetcher: async () => Buffer.from('<html>error</html>'),
  });
  assert.ok(result.warnings.some(message => /简介/.test(message)));
  assert.ok(result.warnings.some(message => /封面/.test(message)));
  assert.match(fs.readFileSync(path.join(result.destination.directory, 'tvshow.nfo'), 'utf8'), new RegExp(seriesId));
});

function fixture(t, { cancel = false, failSave = false } = {}) {
  const root = temp(t), target = path.join(root, 'share'); fs.mkdirSync(target);
  const handlers = {}, events = [], opened = [], app = new EventEmitter();
  Object.assign(app, { getVersion: () => 'test', getPath: () => root, commandLine: { appendSwitch() {} },
    requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }) });
  const source = path.resolve(__dirname, '../main.js'), req = createRequire(source);
  const context = vm.createContext({ require: name => name === 'electron'
    ? { app, ipcMain: { handle: (key, fn) => { handlers[key] = fn; } }, protocol: { registerSchemesAsPrivileged() {} },
      dialog: { showOpenDialog: async () => ({ canceled: cancel, filePaths: [target] }) },
      shell: { openPath: async directory => { opened.push(directory); return ''; } } }
    : name === './src/store' ? { getSettings: () => ({ root }), saveTasks() { if (failSave) throw new Error('disk full'); } }
    : name === './src/native/nas-export' ? { ...nas, prepareNasExport: options => nas.prepareNasExport(options, { metadataFetcher, posterFetcher }) }
    : req(name), __dirname: path.dirname(source), process, Buffer, URL, Response, Request, Headers, AbortController,
    console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(source, 'utf8'), context, { filename: source });
  require('./fixtures/trusted-ipc.cjs')(context, handlers);
  context.fixtureSeries = series; context.captureEvent = (channel, data) => events.push({ channel, data });
  const run = code => vm.runInContext(code, context);
  run('seriesRegistry = [fixtureSeries]; sendToRenderer = captureEvent; pumpQueue = () => {}; verifyDownloadQuality = async () => "1080p";');
  return { root, target, handlers, events, opened, context, run };
}

test('ordinary downloads retain their original directory and legacy NAS tasks open their export directory', async t => {
  const h = fixture(t);
  assert.equal((await h.handlers['hongguo-download-batch']({}, { seriesId, seriesTitle: series.series_title, episodes: series.episodes })).success, true);
  const ordinary = h.run('downloadTasks[0]');
  assert.equal(ordinary.customDir, h.context.seriesDownloadDir(h.root, seriesId, series.series_title));
  assert.equal(ordinary.nasDestination, undefined);
  const legacy = path.join(h.target, 'legacy'); fs.mkdirSync(legacy);
  ordinary.nasTargets = [{ directory: legacy }];
  const rejected = await h.handlers['open-folder']({}, ordinary.id);
  assert.equal(rejected.success, false, 'a directory-only legacy NAS copy must be safely rejected');
  assert.match(rejected.error, /重新挂载|重新选择|不可用/, 'the rejection must prompt reselecting the export directory');
  ordinary.nasTargets = [{ root: fs.realpathSync(h.target), directory: fs.realpathSync(legacy), flat: false,
    device: fs.statSync(legacy).dev, seriesId, title: series.series_title, season: 1 }];
  await h.handlers['open-folder']({}, ordinary.id);
  assert.equal(h.opened.at(-1), legacy, 'a complete legacy NAS receipt must still open its export directory');
  fs.rmdirSync(legacy);
  assert.equal((await h.handlers['open-folder']({}, ordinary.id)).success, false, 'a missing NAS export must not silently open the ordinary directory');
});

test('ordinary downloads optionally save series metadata without retargeting videos or writing episode NFO', async t => {
  const h = fixture(t);
  h.context.getCurrentSettings = () => ({ root: h.root, download_metadata: true });
  assert.equal(h.run('applyEditableSettings({}, {download_metadata:true}).download_metadata'), true);
  const result = await h.handlers['hongguo-download-batch']({}, { seriesId, seriesTitle: series.series_title,
    cover: series.cover, episodes: series.episodes, quality: 'auto' });
  assert.equal(result.success, true, result.error);
  const task = h.run('downloadTasks[0]');
  assert.equal(task.nasDestination, undefined);
  assert.ok(fs.existsSync(path.join(task.customDir, 'tvshow.nfo')));
  assert.ok(fs.existsSync(path.join(task.customDir, 'poster.jpg')));
  assert.ok(fs.existsSync(path.join(task.customDir, '简介.txt')));
  assert.deepEqual(fs.readdirSync(task.customDir).filter(name => name.endsWith('.nfo')), ['tvshow.nfo']);
});
