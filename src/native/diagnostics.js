const net = require('node:net');

function parseProxyHostPort(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const url = new URL(rawUrl.includes('://') ? rawUrl : `http://${rawUrl}`);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const defaultPort = { 'http:': 80, 'https:': 443, 'socks4:': 1080, 'socks5:': 1080 }[url.protocol];
    const port = url.port ? Number(url.port) : defaultPort;
    if (!host || !defaultPort || !port) return null;
    const isLoopback = host === 'localhost' || host === '::1' || (net.isIPv4(host) && host.startsWith('127.'));
    return { host, port, isLoopback };
  } catch (_) { return null; }
}

function probeTcpPort(host, port) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    const finish = ok => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1200, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function hasLoopbackBypass(env) {
  const raw = env.no_proxy || env.NO_PROXY || Object.entries(env).find(([key]) => key.toLowerCase() === 'no_proxy')?.[1];
  const items = new Set(String(raw || '').toLowerCase().split(/[,\s]+/));
  return items.has('*') || (items.has('127.0.0.1') && items.has('localhost'));
}

// Use the same resolved proxy as network requests. Never send credentials or URLs to the renderer.
async function checkProxy(proxy, env, probePort) {
  if (proxy.mode === 'direct') return { status: 'ok', detail: '当前为直连模式，无回环代理冲突' };
  if (proxy.mode === 'system' && !proxy.url) return { status: 'ok', detail: '跟随系统代理，未检测到环境代理地址' };
  const parsed = parseProxyHostPort(proxy.url);
  if (!parsed) return { status: 'error', detail: '请检查代理地址和端口' };
  if (parsed.isLoopback) {
    // Keep localhost probes on the loopback interface even if system DNS is misconfigured.
    const { host, port } = parsed;
    const reachable = host === 'localhost'
      ? await probePort('127.0.0.1', port) || await probePort('::1', port)
      : await probePort(host, port);
    if (!reachable) return {
      status: 'error', detail: '本地代理端口未响应，视频或接口请求可能失败',
      suggestion: '请确认代理软件已启动，并核对应用中的代理地址和端口。',
      action: 'fix-loopback-proxy',
    };
  }
  if (!hasLoopbackBypass(env)) return {
    status: 'warn', detail: '已配置代理但 NO_PROXY 未排除 localhost/127.0.0.1',
    suggestion: '若本地播放异常，请检查代理是否绕过本地回环地址。',
    action: 'fix-loopback-proxy',
  };
  return { status: 'ok', detail: parsed.isLoopback ? '本地代理端口可用，已配置回环直连' : '已配置回环直连' };
}

async function diagnoseLocalPlay({
  proxy = { mode: 'direct' }, env = process.env, probePort = probeTcpPort,
  gpuStatus = {}, ffmpegInfo = {}, streamStats,
} = {}) {
  const checks = [{ id: 'proxy-loopback', name: '本地回环代理', ...await checkProxy(proxy, env, probePort) }];
  const enabled = /^enabled/.test(gpuStatus.video_decode || '');
  checks.push({
    id: 'hevc-decode', name: 'GPU 视频解码', status: enabled ? 'ok' : 'warn',
    detail: enabled ? '硬件视频解码已启用，HEVC 支持取决于设备和驱动' : '未检测到已启用的硬件视频解码',
    ...(!enabled && { suggestion: '如遇黑屏有声，请尝试软件解码或兼容转码。' }),
  });
  const available = ffmpegInfo.ffmpeg && ffmpegInfo.ffprobe;
  checks.push({
    id: 'ffmpeg', name: '本地转码组件 (FFmpeg)', status: available ? 'ok' : 'warn',
    detail: available ? '已检测到 FFmpeg 和 FFprobe' : 'FFmpeg 或 FFprobe 不可用，兼容转码与下载校验可能受限',
    ...(!available && { suggestion: '请重新安装适用于当前系统的完整应用包。' }),
  });
  if (streamStats) {
    const mb = (Number(streamStats.cachedBytes || 0) / (1024 * 1024)).toFixed(1);
    const hits = Number(streamStats.hits || 0);
    const total = hits + Number(streamStats.misses || 0);
    const hitRate = total > 0 ? Math.round(hits / total * 100) : 0;
    checks.push({
      id: 'stream-cache', name: '本地媒体代理缓存', status: 'ok',
      detail: `已缓存 ${mb} MB（命中率 ${hitRate}%）`,
    });
  }
  const overall = checks.some(c => c.status === 'error') ? 'error' : checks.some(c => c.status === 'warn') ? 'warn' : 'ok';
  const summary = overall === 'ok' ? '本地播放环境检查通过'
    : overall === 'warn' ? '发现可能影响播放的设置，请查看下方建议。' : '发现播放环境异常，请检查下方项目。';
  return { success: true, overall, summary, checkedAt: Date.now(), checks };
}

async function openFirewallSettings({ platform = process.platform, openExternal }) {
  const target = platform === 'darwin' ? 'x-apple.systempreferences:com.apple.preference.security?Firewall'
    : platform === 'win32' ? 'windowsdefender://network' : null;
  if (!target) return { success: true, unsupported: true, message: '请在系统设置中检查防火墙规则（Linux 可检查 ufw / firewalld 是否放行本应用）' };
  try {
    await openExternal(target);
    return { success: true, message: '已打开系统防火墙设置' };
  } catch (_) { return { success: false, error: '无法打开防火墙设置' }; }
}

function ensureNoProxyLoopback(env = process.env) {
  const existing = String(env.NO_PROXY || env.no_proxy || '').trim();
  const parts = existing ? existing.split(/[,\s]+/).map(s => s.trim()).filter(Boolean) : [];
  const lower = new Set(parts.map(s => s.toLowerCase()));
  let changed = false;
  for (const host of ['127.0.0.1', 'localhost', '::1']) {
    if (!lower.has(host) && !lower.has('*')) {
      parts.push(host);
      lower.add(host);
      changed = true;
    }
  }
  if (changed) {
    const joined = parts.join(',');
    env.NO_PROXY = joined;
    env.no_proxy = joined;
  }
  return { changed, value: env.NO_PROXY || env.no_proxy || '' };
}

async function fixLoopbackProxy({
  env = process.env,
  settings = {},
  applyProxy,
  saveSettings,
  probePort = probeTcpPort,
} = {}) {
  const actions = [];
  const bypass = ensureNoProxyLoopback(env);
  if (bypass.changed) actions.push('已将 127.0.0.1, localhost, ::1 加入 NO_PROXY');
  const envVars = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
  for (const key of envVars) {
    const parsed = parseProxyHostPort(env[key]);
    if (parsed?.isLoopback) {
      const ok = await probePort(parsed.host, parsed.port);
      if (!ok) {
        delete env[key];
        actions.push(`已清理失效环境变量 ${key}`);
      }
    }
  }
  let nextSettings = { ...settings };
  let switchedToDirect = false;
  if (settings.proxy_enabled !== false && settings.proxy_mode === 'custom') {
    const customUrl = settings.proxy_url
      || (settings.proxy_host ? `${settings.proxy_host}${settings.proxy_port ? `:${settings.proxy_port}` : ''}` : '');
    const parsed = parseProxyHostPort(customUrl);
    if (parsed?.isLoopback) {
      const ok = parsed.host === 'localhost'
        ? await probePort('127.0.0.1', parsed.port) || await probePort('::1', parsed.port)
        : await probePort(parsed.host, parsed.port);
      if (!ok) {
        nextSettings = { ...nextSettings, proxy_enabled: false, proxy_mode: 'direct' };
        switchedToDirect = true;
        actions.push('检测到失效的本地自定义代理，已切换为直连模式');
      }
    }
  }
  if (switchedToDirect && typeof saveSettings === 'function') await saveSettings(nextSettings);
  if (typeof applyProxy === 'function') {
    await applyProxy(nextSettings);
    actions.push('已刷新应用网络代理会话');
  }
  return {
    success: true,
    switchedToDirect,
    actions: actions.length ? actions : ['回环代理配置正常，无需额外修复'],
  };
}

module.exports = { diagnoseLocalPlay, openFirewallSettings, fixLoopbackProxy, ensureNoProxyLoopback };
