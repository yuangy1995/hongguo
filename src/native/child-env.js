const path = require('node:path');

const PROXY_ENV_KEYS = new Set(['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']);

function localMediaEnv(env = process.env, executable = '') {
  const copy = {};
  for (const [key, value] of Object.entries(env)) {
    if (!PROXY_ENV_KEYS.has(key.toLowerCase())) copy[key] = value;
  }
  // An external Linux tool must not load libraries shipped inside the AppImage.
  if (process.platform === 'linux' && executable && copy.APPDIR) {
    const root = path.resolve(copy.APPDIR);
    const bundled = item => {
      const resolved = path.resolve(item);
      return resolved === root || resolved.startsWith(`${root}${path.sep}`);
    };
    if (!bundled(executable)) {
      for (const key of ['LD_LIBRARY_PATH', 'LD_PRELOAD']) {
        if (!copy[key]) continue;
        const entries = copy[key].split(key === 'LD_PRELOAD' ? /[:\s]+/ : ':').filter(item => item && !bundled(item));
        if (entries.length) copy[key] = entries.join(':');
        else delete copy[key];
      }
    }
  }
  return copy;
}

module.exports = { localMediaEnv };
