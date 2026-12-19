// Offline FFmpeg discovery regression. Temporary files only; no app launch or user data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const source = path.resolve(__dirname, '../main.js');
const main = fs.readFileSync(source, 'utf8');
const discovery = main.slice(main.indexOf('function resolveFfmpeg('), main.indexOf('function probeDuration('));
const decryption = main.slice(main.indexOf('async function decryptContentKeyFile('), main.indexOf('/** Encrypted sources and compatibility'));
assert(discovery.startsWith('function resolveFfmpeg(') && decryption.startsWith('async function decryptContentKeyFile('));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-ffmpeg-'));

function load(platform = 'win32', packaged = false) {
  const dir = fs.mkdtempSync(path.join(root, 'case-'));
  const context = vm.createContext({
    fs, path: { ...path, delimiter: platform === 'win32' ? ';' : path.delimiter }, __dirname: dir,
    app: { isPackaged: packaged },
    process: { platform, arch: 'x64', resourcesPath: path.join(dir, 'resources'), env: { PATH: '' } },
  });
  const childEnv = fs.readFileSync(path.join(__dirname, '../src/native/child-env.js'), 'utf8');
  context.localMediaEnv = vm.runInNewContext(childEnv + '\nlocalMediaEnv', { process: context.process, require, module: {} });
  vm.runInContext(discovery + '\n' + decryption, context, { filename: source });
  const tool = relative => {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'fixture', { mode: 0o755 });
    return file;
  };
  return { dir, context, tool };
}

(async () => {
  const failures = [];
  async function check(name, fn) {
    try { await fn(); console.log('PASS ' + name); }
    catch (error) { failures.push(name); console.error('FAIL ' + name + ': ' + error.message); }
  }
  await check('Windows falls back to quoted PATH directories when bundled tools are absent', () => {
    const h = load(), ff = h.tool('tools with spaces/ffmpeg.exe'), fp = h.tool('tools with spaces/ffprobe.exe');
    h.context.process.env.PATH = `missing;"${path.dirname(ff)}";other`;
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), ff);
    assert.equal(h.context.resolveFfmpeg('ffprobe'), fp);
  });
  await check('Windows keeps bundled tools first and unquoted PATH fallback working', () => {
    const h = load(), bundled = h.tool('resources/bin/ffmpeg.exe'), system = h.tool('system/ffmpeg.exe');
    h.context.process.env.PATH = path.dirname(system);
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), bundled);
    fs.unlinkSync(bundled);
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), system);
  });
  await check('Windows retains WinGet fallback with no PATH entry', () => {
    const h = load(), ff = h.tool('Microsoft/WinGet/Packages/Gyan.FFmpeg/build/bin/ffmpeg.exe');
    h.context.process.env.LOCALAPPDATA = h.dir;
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), ff);
  });
  await check('Packaged builds ignore PATH and WinGet', () => {
    const h = load('win32', true), system = h.tool('system/ffmpeg.exe'), winget = h.tool('Microsoft/WinGet/Packages/Gyan.FFmpeg/build/bin/ffmpeg.exe');
    h.context.process.env.PATH = path.dirname(system);
    h.context.process.env.LOCALAPPDATA = h.dir;
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), null);
    const bundled = h.tool('resources/bin/ffmpeg.exe');
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), bundled);
    assert.notEqual(bundled, system);
    assert.notEqual(bundled, winget);
  });
  await check('Missing tools explain recovery before native decryption starts', async () => {
    const h = load();
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), null);
    await assert.rejects(h.context.decryptContentKeyFile('unused', 'unused', '01'.repeat(16)), /FFmpeg.*重新下载.*重启/);
  });
  await check('macOS bundled executable discovery remains unchanged', () => {
    const h = load('darwin'), ff = h.tool('resources/bin/ffmpeg');
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), ff);
  });
  await check('Linux packaged builds reject broken tools without probing PATH, and recheck replaced binaries', () => {
    const h = load('linux', true);
    const bundled = h.tool('resources/bin/ffmpeg');
    const decoder = h.tool('resources/bin/librempeg');
    const external = h.tool('system/ffmpeg');
    h.tool('system/ffprobe');
    const probes = [];
    const env = h.context.process.env;
    Object.assign(env, { PATH: path.dirname(external), APPDIR: h.dir, LD_LIBRARY_PATH: `${h.dir}/usr/lib:/lib64`, HtTp_PrOxY: 'secret' });
    h.context.require = name => {
      assert.equal(name, 'child_process');
      return { execFileSync(file, args, options) {
        probes.push(file);
        assert.equal(args.join(' '), '-version');
        assert.equal(options.env.LD_LIBRARY_PATH, env.LD_LIBRARY_PATH);
        assert.equal(options.env.HtTp_PrOxY, undefined);
        if (fs.statSync(file).size < 10) throw new Error('GLIBC_2.34 not found');
      } };
    };
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), null);
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), null);
    assert.equal(h.context.resolveFfmpeg('ffprobe'), null);
    assert.equal(h.context.resolveFfmpeg('librempeg'), null);
    assert.deepEqual(probes, [bundled, decoder]);
    fs.writeFileSync(bundled, 'repaired fixture');
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), bundled);
    assert.equal(h.context.resolveFfmpeg('ffmpeg'), bundled);
    assert.deepEqual(probes, [bundled, decoder, bundled]);
  });
  await check('Linux development fallback filters AppImage paths and mixed-case proxy variables only for external tools', () => {
    const h = load('linux');
    const bundled = h.tool('resources/bin/ffprobe'), external = h.tool('system/ffprobe');
    const env = h.context.process.env;
    // LD_* entries use colons even when the fixture's host has drive letters.
    const app = '/opt/hongguo';
    const lib = `${app}/lib`;
    Object.assign(env, { PATH: path.dirname(external), APPDIR: app, LD_LIBRARY_PATH: `${lib}:${app}-other:/lib64`,
      LD_PRELOAD: `${lib}/injected.so /lib64/libexample.so`, Https_Proxy: 'secret', ALL_proxy: 'secret', No_Proxy: '*' });
    const probes = [];
    h.context.require = () => ({ execFileSync(file, args, options) {
      probes.push({ file, env: options.env });
      if (file === bundled) throw new Error('incompatible glibc');
    } });
    assert.equal(h.context.resolveFfmpeg('ffprobe'), external);
    assert.deepEqual(probes.map(p => p.file), [bundled, external]);
    assert.equal(h.context.localMediaEnv(env, `${app}/bin/ffprobe`).LD_LIBRARY_PATH, env.LD_LIBRARY_PATH);
    assert.equal(probes[1].env.LD_LIBRARY_PATH, `${app}-other:/lib64`);
    assert.equal(probes[1].env.LD_PRELOAD, '/lib64/libexample.so');
    assert.ok(probes.every(p => !Object.keys(p.env).some(key => /_proxy$/i.test(key))));
    assert.equal(env.Https_Proxy, 'secret');
  });
  await check('Linux can select OpenH264 when x264 is missing or unusable', async () => {
    const picker = main.slice(main.indexOf('function conversionNotice('), main.indexOf('const compatPreparing ='));
    for (const list of ['libopenh264', 'libx264 libopenh264']) {
      const h = load('linux');
      const tried = [];
      h.context.compatEncoder = null;
      h.context.require = () => ({ execFile(file, args, options, done) {
        if (args.includes('-encoders')) queueMicrotask(() => done(null, list));
        else {
          const encoder = args[args.indexOf('-c:v') + 1];
          tried.push(encoder);
          queueMicrotask(() => done(encoder !== 'libopenh264'));
        }
        return {};
      } });
      vm.runInContext(picker, h.context, { filename: source });
      const encoder = await h.context.pickH264Encoder('/fixture/ffmpeg', {});
      assert.equal(encoder, 'libopenh264');
      assert.deepEqual(tried, list.split(' '));
      assert.equal(h.context.conversionNotice({ encoder, fastConversion: true }), '');
    }
  });
  assert.equal(failures.length, 0, failures.join('; '));
})().catch(error => { console.error(error.message); process.exitCode = 1; })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }));
