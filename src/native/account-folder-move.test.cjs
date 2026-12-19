const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountLibrary } = require('./account-library');

function createHarness() {
  let shelf = [];
  const folders = [
    { id: '101', name: '古装甜宠', items: [] },
    { id: '202', name: '悬疑烧脑', items: [] },
    { id: '303', name: '空收藏夹', items: [] },
  ];
  const writes = [];

  const request = async (path, _params = {}, rawBody = null) => {
    const body = rawBody ? JSON.parse(JSON.stringify(rawBody)) : null;
    if (path === '/reading/bookapi/bookshelf/video/list/v1/' || path === '/reading/bookapi/bookshelf/video/info/v1/') {
      return {
        code: 0,
        data: {
          has_more: false,
          video_shelf_info: shelf.map(item => ({
            series_id_str: item.id,
            book_id_str: item.id,
            book_type: 2,
            content_type: 1,
            video_data: { series_id_str: item.id, series_title: item.title, series_cover_url: item.cover },
          })),
        },
      };
    }
    if (path === '/reading/distribution/bookshelf_folder/list/v1/') {
      return {
        code: 0,
        data: {
          has_more: false,
          folders: folders.map(f => ({ folder_id_str: f.id, folder_name: f.name })),
        },
      };
    }
    if (path === '/reading/distribution/bookshelf_folder/detail/v1/') {
      const folderId = String(body?.folder_id);
      const folder = folders.find(f => f.id === folderId);
      return {
        code: 0,
        data: {
          has_more: false,
          items: (folder?.items || []).map(item => ({
            item_id_str: item.itemId || item.id,
            series_id_str: item.id,
            book_type: 2,
            content_type: 1,
            video_detail: { video_data: { series_id_str: item.id, series_title: item.title, series_cover_url: item.cover } },
          })),
        },
      };
    }
    if (path === '/reading/bookapi/bookshelf/video/update/v1/') {
      writes.push({ path, body });
      for (const row of body?.update_bookshelf_video_list || []) {
        const id = String(row.book_id);
        if (row.video_shelf_operate_type === 0 && !shelf.some(s => s.id === id)) {
          shelf.push({ id, title: `剧${id}`, cover: '' });
        } else if (row.video_shelf_operate_type === 1) {
          shelf = shelf.filter(s => s.id !== id);
        }
      }
      return { code: 0, data: {} };
    }
    if (path === '/reading/distribution/bookshelf_folder/item/update/v1/') {
      writes.push({ path, body });
      for (const op of body?.operators || []) {
        const folderId = String(op.folder_id);
        const itemId = String(op.item_id);
        const folder = folders.find(f => f.id === folderId);
        if (!folder) continue;
        if (op.operate_type === 1) {
          if (!folder.items.some(i => i.id === itemId || i.itemId === itemId)) {
            folder.items.push({ id: itemId, itemId, title: `剧${itemId}`, cover: '' });
          }
        } else if (op.operate_type === 2) {
          folder.items = folder.items.filter(i => i.id !== itemId && i.itemId !== itemId);
        }
      }
      return { code: 0, data: {} };
    }
    throw new Error(`Unexpected path: ${path}`);
  };

  const library = createAccountLibrary({
    request,
    cleanText: v => String(v || '').trim(),
    cleanCover: v => String(v || '').trim(),
    now: () => 1_700_000_000_000,
    userId: () => '999',
  });
  return { library, folders, setShelf: rows => { shelf = rows; }, writes };
}

test('account-library lists empty official folders and moves favorites between folders safely', async () => {
  const { library, folders, writes } = createHarness();
  folders[0].items.push({ id: '7100001', itemId: '7100001', title: '剧7100001', cover: '' });

  const initial = await library.read('favorite');
  assert.equal(initial.length, 1);
  assert.deepEqual(initial[0].folderIds, ['101']);
  assert.deepEqual(library.favoriteFolders().map(f => f.id), ['101', '202', '303']);

  // Move from folder 101 to empty folder 303
  const moved = await library.change({
    kind: 'favorite',
    action: 'moveFolder',
    seriesId: '7100001',
    targetFolderId: '303',
  });
  assert.deepEqual(moved.entry.folderIds, ['303']);
  assert.deepEqual(moved.entry.folderNames, ['空收藏夹']);

  // Move folder-only item to ungrouped: must add to main shelf BEFORE removing folder membership
  writes.length = 0;
  const ungrouped = await library.change({
    kind: 'favorite',
    action: 'moveFolder',
    seriesId: '7100001',
    targetFolderId: '',
  });
  assert.equal(ungrouped.entry.onShelf, true);
  assert.deepEqual(ungrouped.entry.folderIds, []);
  assert.equal(writes[0].path, '/reading/bookapi/bookshelf/video/update/v1/');
  assert.equal(writes[1].path, '/reading/distribution/bookshelf_folder/item/update/v1/');

  // Reject unknown folder ID
  await assert.rejects(
    library.change({ kind: 'favorite', action: 'moveFolder', seriesId: '7100001', targetFolderId: '999' }),
    /目标收藏夹不存在/,
  );
});

test('large favorites load concurrently and retry smaller pages without skipping any offset', async () => {
  let clock = 0, active = 0, peak = 0;
  const limits = [];
  const library = createAccountLibrary({
    now: () => clock, cleanText: String, cleanCover: String,
    request: async (path, _params, raw) => {
      if (path.includes('/bookshelf/video/')) return { code: 0, data: null };
      if (path.includes('/list/')) return { code: 0, data: {
        folders: Array.from({ length: 6 }, (_, i) => ({ folder_id: i + 1, folder_name: `夹${i}`, item_count: 60 })),
      } };
      const { folder_id: id, limit, offset } = JSON.parse(JSON.stringify(raw));
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (id === 1) {
        limits.push([offset, limit]);
        if (offset === 0 && limit > 5) throw Object.assign(new Error('timeout'), { status: 504 });
      }
      clock += 1000;
      const end = Math.min(60, offset + limit);
      return { code: 0, data: {
        items: Array.from({ length: end - offset }, (_, i) => ({ series_id: id * 1000 + offset + i })),
        has_more: end < 60, next_offset: end,
      } };
    },
  });
  const items = await library.read('favorite');
  assert.equal(peak, 3);
  assert.deepEqual(limits.slice(0, 5), [[0, 20], [0, 10], [0, 5], [5, 5], [10, 10]]);
  assert.equal(items.length, 360);
  assert.ok(library.favoriteFolders().every(folder => folder.loaded && folder.loadedCount === 60));
});

test('timed-out folders recover independently and partial reads cannot confirm destructive changes', async () => {
  let clock = 0, writes = 0;
  const calls = [];
  const library = createAccountLibrary({
    now: () => clock, cleanText: String, cleanCover: String,
    request: async (path, _params, raw) => {
      if (path.includes('/update/')) writes++;
      if (path.includes('/bookshelf/video/')) return { code: 0, data: { video_shelf_info: [{ series_id: 77 }] } };
      if (path.includes('/list/')) return { code: 0, data: { folders: [
        { folder_id: 7, folder_name: '同名' }, { folder_id: 8, folder_name: '同名' },
      ] } };
      const id = JSON.parse(JSON.stringify(raw)).folder_id;
      calls.push(id);
      if (id === 7) clock += 21000;
      return { code: 0, data: { items: [{ series_id: 77 }, { series_id: id * 100 }] } };
    },
  });
  assert.deepEqual((await library.read('favorite')).map(row => row.id), ['77', '700']);
  assert.deepEqual(library.favoriteFolders().map(folder => folder.loaded), [true, false]);
  await assert.rejects(library.readFavoriteFolder('9'), /目标收藏夹不存在/);
  const items = await library.readFavoriteFolder('8');
  assert.deepEqual(calls, [7, 8]);
  assert.deepEqual(items.map(row => row.id), ['77', '700', '800']);
  assert.deepEqual(items[0].folderIds, ['7', '8']);
  assert.ok(items[0].onShelf);
  await assert.rejects(library.change({ kind: 'favorite', seriesId: '77', value: false }), /未读取完整/);
  assert.equal(writes, 0);
});
