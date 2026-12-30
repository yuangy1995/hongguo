import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SIDEBAR_MODULE_ITEMS,
  SIDEBAR_VISIBILITY_STORAGE_KEY,
  readHiddenSidebarItems,
  writeHiddenSidebarItems,
  toggleSidebarItemVisibility,
  resetHiddenSidebarItems,
  resolveInitialPage,
} from '../../sidebarModules.mjs';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('sidebar module visibility persists toggled items and ignores invalid or settings ids', () => {
  const storage = memoryStorage();
  assert.equal(readHiddenSidebarItems(storage).size, 0);

  let hidden = toggleSidebarItemVisibility('immersive', storage);
  assert.deepEqual([...hidden], ['immersive']);

  hidden = toggleSidebarItemVisibility('settings', storage);
  assert.deepEqual([...hidden], ['immersive']);

  storage.setItem(SIDEBAR_VISIBILITY_STORAGE_KEY, JSON.stringify(['immersive', 'settings', 'unknown', 'history']));
  assert.deepEqual([...readHiddenSidebarItems(storage)], ['immersive', 'history']);

  hidden = toggleSidebarItemVisibility('immersive', storage);
  assert.deepEqual([...hidden], ['history']);

  hidden = resetHiddenSidebarItems(storage);
  assert.equal(hidden.size, 0);
  assert.equal(storage.getItem(SIDEBAR_VISIBILITY_STORAGE_KEY), null);
});

test('resolveInitialPage falls back to the first visible main page or settings', () => {
  assert.equal(resolveInitialPage([]), 'browse');
  assert.equal(resolveInitialPage(['browse']), 'immersive');
  assert.equal(resolveInitialPage(['browse', 'new-dramas']), 'immersive');
  assert.equal(resolveInitialPage(['browse', 'immersive']), 'player');
  const allMain = SIDEBAR_MODULE_ITEMS.filter((item) => item.group === 'main').map((item) => item.id);
  assert.equal(resolveInitialPage(allMain), 'settings');
  assert.deepEqual([...writeHiddenSidebarItems(['browse', 'new-dramas', 'theme'], memoryStorage())], ['browse']);
});

test('sidebar keeps desktop pages, omits removed modules and recovers from malformed storage', () => {
  const storage = memoryStorage();
  storage.setItem(SIDEBAR_VISIBILITY_STORAGE_KEY, '{');
  assert.equal(readHiddenSidebarItems(storage).size, 0);
  const hidden = writeHiddenSidebarItems(['account', 'feed', 'settings', 'calendar', 'diagnostics', 'collapse', 'history', 'history'], storage);
  assert.deepEqual([...hidden], ['diagnostics', 'collapse', 'history']);
  assert.equal(resolveInitialPage(new Set(['browse', 'new-dramas', 'immersive', 'download'])), 'player');
});
