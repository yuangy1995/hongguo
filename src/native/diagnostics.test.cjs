const test = require('node:test');
const assert = require('node:assert/strict');
const { createProxyConfig } = require('./proxy-config');
const { diagnoseLocalPlay, openFirewallSettings, fixLoopbackProxy } = require('./diagnostics');

const normal = {
  ffmpegInfo: { ffmpeg: '/private/ffmpeg', ffprobe: '/private/ffprobe' },
  gpuStatus: { video_decode: 'enabled' },
};

test('diagnosis checks the configured proxy without changing settings or revealing credentials', async () => {
  const env = Object.freeze({ HTTPS_PROXY: 'http://example.invalid:1234' });
  const settings = Object.freeze({ proxy_enabled: true, proxy_mode: 'custom', proxy_host: 'localhost',
    proxy_port: 7890, proxy_username: 'secret-user', proxy_password: 'secret-password' });
  const proxy = createProxyConfig({ env }).resolve(settings);
  const probes = [];
  const report = await diagnoseLocalPlay({ ...normal, env, proxy,
    probePort: async (host, port) => { probes.push([host, port]); return false; },
    streamStats: { hits: 8, misses: 2, cachedBytes: 2 * 1024 * 1024, lines: [{ host: 'private.example' }] },
  });
  assert.deepEqual(probes, [['127.0.0.1', 7890], ['::1', 7890]]);
  assert.equal(report.overall, 'error');
  assert.equal(report.checks.find(c => c.id === 'proxy-loopback').status, 'error');
  assert.equal(report.checks.find(c => c.id === 'proxy-loopback').action, 'fix-loopback-proxy');
  assert.match(report.checks.find(c => c.id === 'stream-cache').detail, /2\.0 MB.*80%/);
  assert.doesNotMatch(JSON.stringify(report), /private|secret|example/);
});

test('only loopback proxies are probed and explicit direct mode ignores environment proxies', async () => {
  const env = { HTTPS_PROXY: 'http://127.0.0.1:7890', No_Proxy: 'LOCALHOST,127.0.0.1' };
  const probePort = () => assert.fail('unexpected probe');
  for (const proxy of [
    createProxyConfig({ env }).resolve({ proxy_enabled: false }),
    { mode: 'system', url: null },
    { mode: 'custom', url: 'http://127.0.0.1.example.invalid:7890' },
  ]) {
    const report = await diagnoseLocalPlay({ ...normal, env, proxy, probePort });
    assert.equal(report.overall, 'ok');
  }
  const broken = await diagnoseLocalPlay({ ...normal, proxy: { mode: 'custom', url: null }, probePort });
  assert.equal(broken.overall, 'error');
});

test('loopback bypass, GPU and FFprobe warnings reflect actual capabilities', async () => {
  const proxy = { mode: 'custom', url: 'socks5://[::1]' };
  const probePort = async (host, port) => host === '::1' && port === 1080;
  const report = await diagnoseLocalPlay({ proxy, env: {}, probePort, gpuStatus: { video_decode: 'disabled' }, ffmpegInfo: { ffmpeg: true } });
  assert.equal(report.overall, 'warn');
  assert.deepEqual(report.checks.filter(c => c.status === 'warn').map(c => c.id), ['proxy-loopback', 'hevc-decode', 'ffmpeg']);
  assert.equal((await diagnoseLocalPlay({ ...normal, proxy, env: { NO_PROXY: '*' }, probePort })).overall, 'ok');
});

test('firewall shortcut opens only fixed system settings and never changes rules', async () => {
  const urls = [];
  const openExternal = async url => urls.push(url);
  for (const platform of ['darwin', 'win32']) {
    assert.equal((await openFirewallSettings({ platform, openExternal })).success, true);
  }
  assert.equal((await openFirewallSettings({ platform: 'linux', openExternal })).unsupported, true);
  assert.deepEqual(urls, ['x-apple.systempreferences:com.apple.preference.security?Firewall', 'windowsdefender://network']);
  const failed = await openFirewallSettings({ platform: 'win32', openExternal: async () => { throw new Error('private'); } });
  assert.equal(failed.success, false);
  assert.doesNotMatch(failed.error, /private/);
});

test('fixLoopbackProxy updates NO_PROXY and switches unreachable custom host/port loopback proxy to direct', async () => {
  const env = { HTTP_PROXY: 'http://127.0.0.1:17890' };
  let saved = null;
  let applied = null;
  const result = await fixLoopbackProxy({
    env,
    settings: { proxy_enabled: true, proxy_mode: 'custom', proxy_host: 'localhost', proxy_port: 17891 },
    probePort: async () => false,
    saveSettings: async next => { saved = next; },
    applyProxy: async next => { applied = next; },
  });
  assert.equal(result.success, true);
  assert.equal(result.switchedToDirect, true);
  assert.equal(env.HTTP_PROXY, undefined);
  assert.match(env.NO_PROXY, /127\.0\.0\.1/);
  assert.match(env.NO_PROXY, /localhost/);
  assert.equal(saved.proxy_mode, 'direct');
  assert.equal(saved.proxy_enabled, false);
  assert.equal(applied.proxy_mode, 'direct');
});
