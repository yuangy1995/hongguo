const PROXY_ENV_KEYS = new Set(['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']);

function localMediaEnv(env = process.env) {
  const copy = {};
  for (const [key, value] of Object.entries(env)) {
    if (!PROXY_ENV_KEYS.has(key.toLowerCase())) copy[key] = value;
  }
  return copy;
}

module.exports = { localMediaEnv };
