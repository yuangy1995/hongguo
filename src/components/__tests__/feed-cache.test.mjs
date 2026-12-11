import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FEED_CACHE_LIMIT,
  FEED_SNAPSHOT_KEY,
  FEED_SNAPSHOT_MAX_AGE_MS,
  clearFeedCache,
  feedCacheKey,
  readFeedCache,
  readPersistedFeedSnapshot,
  writeFeedCache,
} from '../feedCache.mjs';

const item = id => ({ series_id: String(id), series_title: `剧${id}` });

test('feed cache separates App and website while other sources keep one catalog', () => {
  clearFeedCache();
  writeFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama', 'app'), [item(1)]);
  assert.equal(readFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama', 'web')), null);
  writeFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama', 'web'), [item(2)]);
  assert.deepEqual(readFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama')).items, [item(1)]);
  assert.deepEqual(readFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama', 'web')).items, [item(2)]);
  assert.equal(feedCacheKey(1, 'xifan', 'hot-drama', 'app'), feedCacheKey(1, 'xifan', 'hot-drama', 'web'));
});

test('feed cache is isolated by source revision, source and category', () => {
  clearFeedCache();
  writeFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama'), [item(1)], 1000);
  const cached = readFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama'));
  assert.deepEqual(cached.items, [item(1)]);
  assert.equal(cached.savedAt, 1000);
  assert.equal(readFeedCache(feedCacheKey(1, 'hongguo', 'hot-real-drama')), null);
  assert.equal(readFeedCache(feedCacheKey(1, 'xifan', 'hot-drama')), null);
  assert.equal(readFeedCache(feedCacheKey(2, 'hongguo', 'hot-drama')), null, 'a source edit must not reuse the previous revision');
});

test('feed cache never stores empty lists or malformed keys', () => {
  clearFeedCache();
  assert.equal(writeFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama'), []), null);
  assert.equal(writeFeedCache('', [item(1)]), null);
  assert.equal(readFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama')), null);
});

test('feed cache keeps the newest entries and drops the oldest', () => {
  clearFeedCache();
  for (let index = 0; index <= FEED_CACHE_LIMIT; index++) {
    writeFeedCache(feedCacheKey(1, 'hongguo', `page-${index}`), [item(index)], index);
  }
  assert.equal(readFeedCache(feedCacheKey(1, 'hongguo', 'page-0')), null, 'oldest entry must be evicted');
  assert.deepEqual(readFeedCache(feedCacheKey(1, 'hongguo', `page-${FEED_CACHE_LIMIT}`)).items, [item(FEED_CACHE_LIMIT)]);
});

test('clearFeedCache drops every revision and source', () => {
  clearFeedCache();
  writeFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama'), [item(1)]);
  writeFeedCache(feedCacheKey(1, 'xifan', 'hot-drama'), [item(2)]);
  clearFeedCache();
  assert.equal(readFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama')), null);
  assert.equal(readFeedCache(feedCacheKey(1, 'xifan', 'hot-drama')), null);
});

test('persisted feed snapshot hydrates cold starts, enforces TTL, and skips custom sources', () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, val) => store.set(key, String(val)),
    removeItem: key => store.delete(key),
  };
  try {
    clearFeedCache();
    const now = 1_700_000_000_000;
    writeFeedCache(feedCacheKey(1, 'hongguo', 'hot-drama', 'app'), [item(42)], now);
    writeFeedCache(feedCacheKey(1, 'custom:11111111-2222-3333-4444-555555555555', 'hot-drama', 'app'), [item(99)], now);
    assert.ok(store.has(FEED_SNAPSHOT_KEY));
    const snap = readPersistedFeedSnapshot('hongguo', 'hot-drama', 'app', now + 1000);
    assert.deepEqual(snap, { items: [item(42)], savedAt: now });
    assert.equal(readPersistedFeedSnapshot('hongguo', 'hot-drama', 'app', now + FEED_SNAPSHOT_MAX_AGE_MS + 1), null);
    assert.equal(readPersistedFeedSnapshot('custom:11111111-2222-3333-4444-555555555555', 'hot-drama', 'app', now), null);
    clearFeedCache();
    assert.equal(store.has(FEED_SNAPSHOT_KEY), false);
  } finally {
    delete globalThis.localStorage;
  }
});
