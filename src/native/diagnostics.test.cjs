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

test('diagnoseLocalPlay and fixLoopbackProxy work with real proxy_host/proxy_port settings and createProxyConfig', async () => {
  // Case 1: Dead custom loopback proxy configured via proxy_host/proxy_port
  const env1 = { HTTP_PROXY: 'http://127.0.0.1:7890', HTTPS_PROXY: 'http://127.0.0.1:7890' };
  const proxyCfg1 = createProxyConfig({ env: env1 });
  const deadSettings = { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: '7890' };
  const beforeReport = await diagnoseLocalPlay({ ...normal, env: env1, settings: deadSettings, probePort: async () => false });
  assert.equal(beforeReport.checks.find(c => c.id === 'proxy-loopback').status, 'error');

  let saved1 = null;
  const fix1 = await fixLoopbackProxy({
    env: env1,
    settings: deadSettings,
    saveSettings: async (s) => { saved1 = s; },
    applyProxy: async (s) => { proxyCfg1.applyToEnv(proxyCfg1.resolve(s), env1); },
    probePort: async () => false,
  });
  assert.equal(fix1.switchedToDirect, true);
  assert.equal(saved1.proxy_enabled, false);
  assert.equal(saved1.proxy_mode, 'direct');
  assert.equal(env1.HTTP_PROXY, undefined);
  assert.equal(env1.HTTPS_PROXY, undefined);
  assert.ok(env1.NO_PROXY.includes('127.0.0.1'));
  const afterReport1 = await diagnoseLocalPlay({ ...normal, env: env1, settings: saved1, probePort: async () => false });
  assert.equal(afterReport1.checks.find(c => c.id === 'proxy-loopback').status, 'ok');
  assert.match(afterReport1.summary, /设置 → 来源与网络/);

  // Case 2: Live custom loopback proxy keeps NO_PROXY loopback bypass after applyToEnv
  const env2 = {};
  const proxyCfg2 = createProxyConfig({ env: env2 });
  const liveSettings = { proxy_enabled: true, proxy_mode: 'custom', proxy_host: '127.0.0.1', proxy_port: '7890' };
  proxyCfg2.applyToEnv(proxyCfg2.resolve(liveSettings), env2);
  assert.ok(env2.NO_PROXY.includes('127.0.0.1'));
  assert.ok(env2.NO_PROXY.includes('localhost'));
  const fix2 = await fixLoopbackProxy({
    env: env2,
    settings: liveSettings,
    applyProxy: async (s) => { proxyCfg2.applyToEnv(proxyCfg2.resolve(s), env2); },
    probePort: async () => true,
  });
  assert.equal(fix2.switchedToDirect, false);
  assert.equal(env2.HTTP_PROXY, 'http://127.0.0.1:7890');
  assert.ok(env2.NO_PROXY.includes('127.0.0.1'));
  const afterReport2 = await diagnoseLocalPlay({ ...normal, env: env2, settings: liveSettings, probePort: async () => true });
  assert.equal(afterReport2.checks.find(c => c.id === 'proxy-loopback').status, 'ok');

  // Case 3: System mode with dead loopback env switches to direct and keeps dead env cleaned after applyProxy
  const env3 = { HTTP_PROXY: 'http://127.0.0.1:18999' };
  const proxyCfg3 = createProxyConfig({ env: env3 });
  const sysSettings = { proxy_enabled: true, proxy_mode: 'system' };
  let saved3 = null;
  const fix3 = await fixLoopbackProxy({
    env: env3,
    settings: sysSettings,
    saveSettings: async (s) => { saved3 = s; },
    applyProxy: async (s) => { proxyCfg3.applyToEnv(proxyCfg3.resolve(s), env3); },
    probePort: async () => false,
  });
  assert.equal(fix3.switchedToDirect, true);
  assert.equal(saved3.proxy_enabled, false);
  assert.equal(saved3.proxy_mode, 'direct');
  assert.equal(env3.HTTP_PROXY, undefined);
  assert.ok(env3.NO_PROXY.includes('127.0.0.1'));
});
