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

  storage.setItem(SIDEBAR_VISIBILITY_STORAGE_KEY, JSON.stringify(['immersive', 'settings', 'unknown', 'calendar']));
  assert.deepEqual([...readHiddenSidebarItems(storage)], ['immersive', 'calendar']);

  hidden = toggleSidebarItemVisibility('immersive', storage);
  assert.deepEqual([...hidden], ['calendar']);

  hidden = resetHiddenSidebarItems(storage);
  assert.equal(hidden.size, 0);
  assert.equal(storage.getItem(SIDEBAR_VISIBILITY_STORAGE_KEY), null);
});

test('resolveInitialPage falls back to the first visible main page or settings', () => {
  assert.equal(resolveInitialPage([]), 'browse');
  assert.equal(resolveInitialPage(['browse']), 'immersive');
  const allMain = SIDEBAR_MODULE_ITEMS.filter((item) => item.group === 'main').map((item) => item.id);
  assert.equal(resolveInitialPage(allMain), 'settings');
  assert.equal(writeHiddenSidebarItems(['browse', 'theme'], memoryStorage()).size, 2);
});

test('sidebar keeps desktop pages, omits removed modules and recovers from malformed storage', () => {
  const storage = memoryStorage();
  storage.setItem(SIDEBAR_VISIBILITY_STORAGE_KEY, '{');
  assert.equal(readHiddenSidebarItems(storage).size, 0);
  const hidden = writeHiddenSidebarItems(['account', 'feed', 'settings', 'calendar', 'diagnostics', 'collapse', 'calendar'], storage);
  assert.deepEqual([...hidden], ['calendar', 'diagnostics', 'collapse']);
  assert.equal(resolveInitialPage(new Set(['browse', 'immersive', 'download'])), 'player');
});
