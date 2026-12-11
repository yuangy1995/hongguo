// Session-scoped playlist cache + persistent first-screen snapshot for cold-start
// instant paint. Leaving/re-entering or relaunching the app paints the last list
// immediately and then revalidates against the source in the background.
export const FEED_CACHE_LIMIT = 24;
export const FEED_SNAPSHOT_KEY = 'hongguo.feed.snapshot.v1';
export const FEED_SNAPSHOT_LIMIT = 8;
export const FEED_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const cache = new Map();

export function feedCacheKey(revision, source, category, catalogChannel = 'app') {
  return `${revision}\u0000${source}\u0000${category}\u0000${source === 'hongguo' ? catalogChannel : ''}`;
}

export function feedSnapshotKey(source, category, catalogChannel = 'app') {
  return `${source}\u0000${category}\u0000${source === 'hongguo' ? catalogChannel : ''}`;
}

function readSnapshotFile(now = Date.now()) {
  try {
    if (typeof localStorage === 'undefined') return [];
    const parsed = JSON.parse(localStorage.getItem(FEED_SNAPSHOT_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    const cutoff = now - FEED_SNAPSHOT_MAX_AGE_MS;
    return parsed.filter(entry => entry && typeof entry.key === 'string' && Array.isArray(entry.items)
      && entry.items.length > 0 && Number(entry.savedAt) >= cutoff).slice(0, FEED_SNAPSHOT_LIMIT);
  } catch (_) {
    return [];
  }
}

export function readPersistedFeedSnapshot(source, category, catalogChannel = 'app', now = Date.now()) {
  if (!source || String(source).startsWith('custom:') || !category) return null;
  const key = feedSnapshotKey(source, category, catalogChannel);
  const found = readSnapshotFile(now).find(entry => entry.key === key);
  return found ? { items: found.items, savedAt: found.savedAt } : null;
}

export function writePersistedFeedSnapshot(source, category, catalogChannel = 'app', items = [], savedAt = Date.now()) {
  if (!source || String(source).startsWith('custom:') || !category || !Array.isArray(items) || items.length === 0) return null;
  try {
    if (typeof localStorage === 'undefined') return null;
    const key = feedSnapshotKey(source, category, catalogChannel);
    const entries = readSnapshotFile(savedAt).filter(entry => entry.key !== key);
    entries.unshift({ key, items: items.slice(0, 60), savedAt });
    localStorage.setItem(FEED_SNAPSHOT_KEY, JSON.stringify(entries.slice(0, FEED_SNAPSHOT_LIMIT)));
    return { items: items.slice(0, 60), savedAt };
  } catch (_) {
    return null;
  }
}

export function readFeedCache(key) {
  return cache.get(key) || null;
}

export function writeFeedCache(key, items, savedAt = Date.now()) {
  if (typeof key !== 'string' || !key || !Array.isArray(items) || items.length === 0) return null;
  cache.delete(key);
  cache.set(key, { items, savedAt });
  while (cache.size > FEED_CACHE_LIMIT) cache.delete(cache.keys().next().value);
  const parts = key.split('\u0000');
  if (parts.length >= 4 && parts[1] && parts[2] && !parts[1].startsWith('custom:')) {
    writePersistedFeedSnapshot(parts[1], parts[2], parts[3] || 'app', items, savedAt);
  }
  return cache.get(key);
}

export function clearFeedCache() {
  cache.clear();
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(FEED_SNAPSHOT_KEY);
  } catch (_) { /* ignore storage cleanup failure */ }
}
