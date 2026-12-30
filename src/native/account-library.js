const { setTimeout: delay } = require('node:timers/promises');

// Request and response contracts cross-checked against the public hongguoTV
// CloudAccount implementation and aston314/hongguo-tv's account list protocols.
const FAVORITES_LIST = '/reading/bookapi/bookshelf/video/list/v1/';
const FAVORITES = '/reading/bookapi/bookshelf/video/info/v1/';
const FAVORITE_FOLDERS_LIST = '/reading/distribution/bookshelf_folder/list/v1/';
const FAVORITE_FOLDERS_DETAIL = '/reading/distribution/bookshelf_folder/detail/v1/';
const FAVORITE_FOLDER_ITEM_WRITE = '/reading/distribution/bookshelf_folder/item/update/v1/';
const FAVORITE_WRITE = '/reading/bookapi/bookshelf/video/update/v1/';
const LIKES = '/reading/ugc/action/mget/v';
const LIKE_WRITE = '/novel/articleapi/do_action/v1/';
const SUBSCRIPTIONS = '/reading/user/subscribe/list/v1/';
const RESERVATION_WRITE = '/reading/bookapi/search/uncover_subscribe/v';
const RESERVATION_REMOVE = '/reading/user/subscribe/delete/v';

const ID_FIELDS = ['series_id', 'book_id', 'vid', 'video_id', 'item_id', 'session_id', 'folder_id'];
const reservationDateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric',
});
const reservationTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const shanghaiDayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
const exactReleaseDate = /\d+\s*[日号]|\d{1,2}[-/.]\d{1,2}/;
const approximateReleaseDate = /\d+\s*[年月]|\d+\s*天内|\d{1,2}:\d{2}|今天|明天|后天|[今明本下]周|周末|[上中下]旬|月初|月底|今年|明年/;
const genericReleaseStatus = /^(即将上线|待上线|上线时间暂未公布|敬请期待)(?:[\s，,。！!、]|$)/;
const isId = value => typeof value === 'string' && /^[1-9]\d{0,29}$/.test(value);
const idOf = value => typeof value === 'number' && !Number.isSafeInteger(value) ? '' : String(value ?? '');
const isTrue = value => value === true || value === 1 || value === '1' || value === 'true';
const isFalse = value => value === false || value === 0 || value === '0' || value === 'false';
const asObject = value => value && typeof value === 'object' && !Array.isArray(value);

function checkResponse(payload, accepted = ['0']) {
  const codes = [payload?.code, payload?.error_code, payload?.data?.code, payload?.data?.error_code];
  if (!accepted.includes(String(codes[0])) || codes.slice(1).some(code => code != null && !accepted.includes(String(code)))) {
    if (codes.some(code => String(code) === '401') ||
        /未登录|登录(?:态|状态)?(?:已)?(?:失效|过期)|请(?:先|重新)登录/.test(String(payload?.data?.description || payload?.message || ''))) {
      throw Object.assign(new Error('红果登录已失效，请重新登录'), { status: 401 });
    }
    throw new Error('红果未确认账号操作，请稍后重试');
  }
  return payload.data;
}

function list(data, field) {
  if (!asObject(data) || !Object.hasOwn(data, field)) throw new Error('红果账号列表格式已变化');
  if (data[field] === null) return [];
  if (!Array.isArray(data[field]) || data[field].some(row => !asObject(row))) throw new Error('红果账号列表格式已变化');
  return data[field];
}

function hasMore(value, optional = false) {
  if (value == null && optional) return false;
  if (!isTrue(value) && !isFalse(value)) throw new Error('红果账号列表分页格式已变化');
  return isTrue(value);
}

function nextOffset(value, offset, step) {
  const next = Number(value);
  return Number.isSafeInteger(next) && next > offset ? next : offset + step;
}

function seriesCard(id, detail, cleanText, cleanCover) {
  return {
    id,
    title: cleanText(detail.series_title || detail.series_name || detail.title || detail.book_name || detail.name),
    cover: cleanCover(detail.series_cover_url || detail.series_cover || detail.cover || detail.cover_url || detail.thumb_url || detail.series_cover_uri || detail.cover_uri || detail.thumb_uri),
  };
}

function reservationSeriesId(schema) {
  try {
    const url = new URL(schema);
    return url.protocol === 'dragon8662:' && url.hostname.toLowerCase() === 'shortseriesdetail'
      ? url.searchParams.get('series_id') : '';
  } catch { return ''; }
}

function reservationTimestamp(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return 0;
  const timestamp = Number(value);
  if (!Number.isSafeInteger(timestamp)) return 0;
  if (timestamp >= 1e9 && timestamp < 1e10) return timestamp * 1000;
  return timestamp >= 1e12 && timestamp < 1e13 ? timestamp : 0;
}

function reservationScheduleInfo(row, cleanText, now) {
  const subtitles = Array.isArray(row.sub_title_list) ? row.sub_title_list.map(entry => entry?.content) : [];
  const hints = [...subtitles, row.expected_rec_text, row.publish_time_text, row.sub_info].map(cleanText).filter(Boolean);
  const concreteHint = hints.find(text => exactReleaseDate.test(text))
    || hints.find(text => approximateReleaseDate.test(text))
    || '';
  const today = shanghaiDayFormatter.format(now);
  const timestamps = [row.schedule_publish_time, row.expected_publish_time].map(reservationTimestamp).filter(Boolean);
  const upcoming = timestamps.find(time => time >= now || shanghaiDayFormatter.format(time) === today);
  const timestamp = upcoming || timestamps[0];
  if (timestamp) {
    const date = reservationDateFormatter.format(timestamp);
    const clock = reservationTimeFormatter.format(timestamp);
    const scheduled = `${upcoming ? '预计' : '原预计'}${date}${clock === '00:00' ? '' : ` ${clock}`}上线`;
    const expired = !upcoming;
    const scheduleNote = expired && concreteHint && !concreteHint.includes(date) ? concreteHint : '';
    return { scheduled, scheduleNote, expired };
  }
  const scheduled = concreteHint
    || hints.map(text => text.match(genericReleaseStatus)?.[1]).find(Boolean) || '';
  return { scheduled, scheduleNote: '', expired: false };
}

function hasActiveReservationPromo(row) {
  return isTrue(row.show_play_icon)
    || (asObject(row.tag_info) && Object.keys(row.tag_info).length > 0)
    || (asObject(row.rec_text_item) && Object.keys(row.rec_text_item).length > 0);
}

function mergeFavoriteRows(shelfRows, folderRows) {
  const merged = new Map();
  const put = row => {
    const existing = merged.get(row.id);
    if (!existing) {
      merged.set(row.id, {
        ...row,
        folderMemberships: [...(row.folderMemberships || [])],
        folderIds: [...(row.folderIds || [])],
        folderNames: [...(row.folderNames || [])],
      });
      return;
    }
    if (!existing.folderName && row.folderName) {
      existing.folderId = row.folderId || '';
      existing.folderName = row.folderName;
    }
    for (const fid of row.folderIds || []) if (!existing.folderIds.includes(fid)) existing.folderIds.push(fid);
    for (const fname of row.folderNames || []) if (!existing.folderNames.includes(fname)) existing.folderNames.push(fname);
    for (const membership of row.folderMemberships || []) {
      if (!existing.folderMemberships.some(item => (
        String(item.folderId) === String(membership.folderId) && String(item.itemId) === String(membership.itemId)
      ))) existing.folderMemberships.push({ ...membership });
    }
    if (!existing.itemId && row.itemId) existing.itemId = row.itemId;
    if (row.onShelf) existing.onShelf = true;
    if (!existing.bookType && row.bookType) existing.bookType = row.bookType;
    if (!existing.contentType && row.contentType) existing.contentType = row.contentType;
    if (!existing.title && row.title) existing.title = row.title;
    if (!existing.cover && row.cover) existing.cover = row.cover;
  };
  for (const row of shelfRows) put(row);
  for (const row of folderRows) put(row);
  return [...merged.values()];
}

function createAccountLibrary({ request, cleanText, cleanCover, now, signal, userId = () => '' }) {
  let latestFavoriteFolders = [];
  let pendingFavorites = null;

  function parseShelfRows(payload) {
    const data = checkResponse(payload);
    // 官方新版接口在空书架或旧 info/v1 停用时返回 code:0 + data:null，按空书架处理。
    if (data == null) return [];
    const favorites = new Map();
    for (const row of list(data, 'video_shelf_info')) {
      const detail = asObject(row.video_detail) ? row.video_detail : (asObject(row.book_info) ? row.book_info : {});
      const video = asObject(row.video_data) ? row.video_data : (asObject(detail.video_data) ? detail.video_data : {});
      const nestedDetail = asObject(video.video_detail) ? video.video_detail : {};
      const id = idOf(video.series_id_str || video.series_id || nestedDetail.series_id_str || nestedDetail.series_id
        || detail.series_id_str || detail.series_id || row.series_id_str || row.series_id || row.book_id_str || row.book_id);
      if (!isId(id)) throw new Error('红果云端收藏剧集编号无效');
      favorites.set(id, {
        ...seriesCard(id, { ...row, ...detail, ...video, ...nestedDetail }, cleanText, cleanCover),
        itemId: idOf(row.book_id_str || row.book_id || row.series_id_str || row.series_id) || id,
        onShelf: true,
        bookType: Math.max(1, Math.floor(Number(row.book_type ?? video.book_type) || 2)),
        contentType: Math.max(1, Math.floor(Number(row.content_type ?? video.content_type) || 1)),
        folderMemberships: [],
        folderIds: [],
        folderNames: [],
        folderId: '',
        folderName: '',
      });
    }
    if (hasMore(data.has_more, true)) throw new Error('红果云端收藏未读取完整，请稍后重试');
    return [...favorites.values()];
  }

  async function readShelf() {
    const uid = String(typeof userId === 'function' ? userId() : (userId || '')).trim();
    const listParams = /^\d{1,30}$/.test(uid) ? { target_user_id: uid } : {};
    let listOk = false;
    let listError = null;
    try {
      const rows = parseShelfRows(await request(FAVORITES_LIST, listParams));
      listOk = true;
      if (rows.length) return rows;
    } catch (error) {
      if (error?.status === 401) throw error;
      listError = error;
    }
    try {
      return parseShelfRows(await request(FAVORITES));
    } catch (error) {
      if (error?.status === 401) throw error;
      if (listOk) return [];
      throw listError || error;
    }
  }

  function appendFolderItems(items, rows, folder) {
    for (const row of rows) {
      const detail = asObject(row?.video_detail) ? row.video_detail : {};
      const video = asObject(detail.video_data) ? detail.video_data : {};
      const id = idOf(video.series_id_str || video.series_id || video.book_id_str || video.book_id
        || detail.series_id_str || detail.series_id || detail.book_id_str || detail.book_id
        || row?.series_id_str || row?.series_id || row?.book_id_str || row?.book_id);
      if (!isId(id)) continue;
      const card = seriesCard(id, { ...row, ...detail, ...video }, cleanText, cleanCover);
      const itemId = idOf(row?.item_id_str || row?.item_id || row?.book_id_str || row?.book_id) || id;
      const bookType = Math.max(1, Math.floor(Number(row?.book_type ?? detail.book_type ?? video.book_type) || 2));
      const contentType = Math.max(1, Math.floor(Number(row?.content_type ?? detail.content_type ?? video.content_type) || 1));
      items.push({
        ...card,
        title: card.title || `剧集 ${id}`,
        itemId,
        onShelf: false,
        bookType,
        contentType,
        folderMemberships: [{ folderId: folder.id, folderName: folder.name, itemId, contentType, bookType }],
        folderIds: [folder.id],
        folderNames: [folder.name],
        folderId: folder.id,
        folderName: folder.name,
      });
    }
  }

  async function readFolderDetail(folder, deadline) {
    const items = [];
    let offset = 0, limit = 20, streak = 0;
    for (let page = 0; page < 500 && now() < deadline;) {
      let data;
      try {
        data = checkResponse(await request(FAVORITE_FOLDERS_DETAIL, {}, {
          folder_id: JSON.rawJSON(folder.id), offset, limit, has_detail: true,
        }, deadline));
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.status === 401) throw error;
        const retry = [502, 503, 504].includes(error?.status)
          || ['ETIMEDOUT', 'ECONNABORTED', 'ERR_NETWORK'].includes(error?.code);
        if (!retry || limit <= 5) break;
        limit = Math.max(5, Math.floor(limit / 2));
        streak = 0;
        continue;
      }
      if (!Array.isArray(data?.items) && data?.items !== null) break;
      appendFolderItems(items, data.items || [], folder);
      if (data.has_more == null || isFalse(data.has_more)) return { items, loaded: true };
      const next = Number(data.next_offset);
      if (!isTrue(data.has_more) || !Number.isSafeInteger(next) || next <= offset) break;
      offset = next;
      page++;
      if (++streak >= 2) { limit = Math.min(20, limit * 2); streak = 0; }
    }
    return { items, loaded: false };
  }

  async function readFavoriteFolders() {
    const start = now();
    const folders = [];
    const seenFolders = new Set();
    let offset = 0;
    for (let page = 0; page < 10; page++) {
      const data = checkResponse(await request(FAVORITE_FOLDERS_LIST, {}, {
        offset, count: 50, preview_items_limit: 4, has_detail: true,
      }, start + 20000));
      if (data === null && !offset) break;
      for (const row of list(data, 'folders')) {
        const folderId = idOf(row?.folder_id_str || row?.folder_id);
        const folderName = cleanText(row?.folder_name || row?.name);
        if (!isId(folderId) || !folderName || seenFolders.has(folderId)) continue;
        seenFolders.add(folderId);
        folders.push({ id: folderId, name: folderName, count: Math.max(0, Number(row.item_count) || 0) });
      }
      if (!hasMore(data.has_more, true)) break;
      const next = Number(data.next_offset);
      if (!Number.isSafeInteger(next) || next <= offset || page === 9 || now() >= start + 20000) {
        throw new Error('红果云端收藏未读取完整，请稍后重试');
      }
      offset = next;
    }
    const count = folders.reduce((sum, folder) => sum + folder.count, 0);
    const deadline = start + Math.min(120000, Math.max(20000, count ? count * 60 : folders.length * 4000));
    let cursor = 0;
    async function worker() {
      while (cursor < folders.length) {
        const folder = folders[cursor++];
        Object.assign(folder, await readFolderDetail(folder, deadline));
      }
    }
    await Promise.all(Array.from({ length: folders.length > 2 ? 3 : 1 }, worker));
    return folders;
  }

  function favoriteItems(snapshot) {
    const { shelf, folders } = snapshot;
    latestFavoriteFolders = folders.map(({ id, name, loaded, items }) => ({ id, name, loaded, loadedCount: items.length }));
    pendingFavorites = folders.some(folder => !folder.loaded) ? snapshot : null;
    return mergeFavoriteRows(shelf, folders.flatMap(folder => folder.items));
  }

  async function readFavorites(requireComplete = true) {
    const [shelf, catalog] = await Promise.allSettled([readShelf(), readFavoriteFolders()]);
    for (const result of [shelf, catalog]) {
      if (result.reason?.status === 401) throw result.reason;
    }
    const folders = catalog.value || [];
    const unavailable = [404, 405].includes(catalog.reason?.status);
    const folderError = !unavailable && catalog.reason;
    // 移动、删除及写后确认必须看到全部成员，不能把超时当成收藏已移除。
    if (shelf.reason && (requireComplete || !folders.some(folder => !folder.loaded || folder.items.length))) throw shelf.reason;
    if (folderError && (requireComplete || !shelf.value?.length)) throw folderError;
    if (requireComplete && folders.some(folder => !folder.loaded)) {
      throw new Error('红果云端收藏未读取完整，请稍后重试');
    }
    return favoriteItems({ shelf: shelf.value || [], folders });
  }

  async function readFavoriteFolder(id) {
    const snapshot = pendingFavorites;
    const folder = snapshot?.folders.find(item => item.id === id);
    if (!folder || folder.loaded) throw new Error('目标收藏夹不存在，请刷新后重试');
    const result = await readFolderDetail(folder, now() + 60000);
    if (pendingFavorites !== snapshot) throw new Error('红果云端收藏未读取完整，请稍后重试');
    folder.loaded = result.loaded;
    folder.items = result.loaded ? result.items : mergeFavoriteRows(folder.items, result.items);
    return favoriteItems(snapshot);
  }

  async function readLikes() {
    const likes = new Map();
    const seenPages = new Set();
    let offset = 0;
    for (let page = 0; page < 200; page++) {
      const data = checkResponse(await request(LIKES, { object_type_list: '6,15,10', action_type: '3', offset, count: 100 }));
      const rows = list(data, 'mixed_data_list');
      const pageKey = JSON.stringify(rows.map(row => row.video_data?.vid_str || row.video_data?.vid || row.video_data?.video_id || row.object_id));
      if (rows.length && seenPages.has(pageKey)) break;
      if (rows.length) seenPages.add(pageKey);
      for (const { video_data: video } of rows) {
        if (!asObject(video)) continue; // The endpoint also includes non-video objects.
        const detail = video.video_detail || {};
        const id = idOf(video.series_id_str || video.series_id);
        const episodeId = idOf(video.vid_str || video.vid || video.video_id);
        const detailId = idOf(detail.series_id_str || detail.series_id);
        const known = likes.get(episodeId);
        if (!isId(id) || !isId(episodeId) || (detailId && id !== detailId) || (known && known.id !== id)) {
          throw new Error('红果云端点赞分集身份无效');
        }
        likes.set(episodeId, {
          ...seriesCard(id, { ...video, ...detail }, cleanText, cleanCover),
          episodeId, episodeIndex: Number(video.vid_index) || 0,
        });
      }
      if (!hasMore(data.has_more)) return [...likes.values()];
      if (!rows.length) break;
      offset = nextOffset(data.next_offset, offset, 100);
    }
    throw new Error('红果云端点赞未读取完整，请稍后重试');
  }

  function reservationCard(row, online, calendar = false) {
    const rawItemId = idOf(row.item_id_str || row.item_id);
    const reservationId = isId(rawItemId) ? rawItemId : '';
    const summary = row.subscribe_data || row.video_data || {};
    const detail = summary.video_detail || summary;
    const id = idOf(detail.series_id_str || detail.series_id || detail.video_data?.series_id || row.series_id_str || row.series_id
      || summary.series_id_str || summary.series_id || row.book_id || reservationSeriesId(row.detail_schema));
    if (!reservationId && (!online || !isId(id))) return null;
    const schedule = online ? { scheduled: '', scheduleNote: '', expired: false } : reservationScheduleInfo(row, cleanText, now());
    const suspectedDelisted = !online && !calendar && schedule.expired && !schedule.scheduleNote && !hasActiveReservationPromo(row);
    return {
      ...seriesCard(isId(id) ? id : '', { ...row, ...summary, ...detail }, cleanText, cleanCover),
      reservationId,
      online,
      scheduled: schedule.scheduled,
      ...(schedule.scheduleNote ? { scheduleNote: schedule.scheduleNote } : {}),
      ...(suspectedDelisted ? { suspectedDelisted: true } : {}),
      reserved: !calendar || isTrue(row.has_subscribed),
    };
  }

  async function readReservations(online) {
    const reservations = new Map();
    let offset = 0;
    let sessionId = '';
    for (let page = 0; page < 200; page++) {
      const data = checkResponse(await request(SUBSCRIPTIONS, {
        tab_type: 13, subscribe_order_type: 0, swipe_type: 0, need_calendar_schema: 'false',
        limit: 20, subscribe_offset: 0, is_online: String(online), offset,
        ...(sessionId ? { session_id: sessionId } : {}),
      }));
      const rows = list(data, 'subscribe_items');
      const before = reservations.size;
      for (const row of rows) {
        if (online ? isFalse(row.is_online) : isTrue(row.is_online)) throw new Error('红果预约上线状态已变化，请刷新后重试');
        const entry = reservationCard(row, online);
        if (!entry) throw new Error('红果云端预约项目编号无效');
        reservations.set(entry.reservationId || entry.id, entry);
      }
      if (!hasMore(data.has_more, true)) return [...reservations.values()];
      if (reservations.size === before) break;
      offset = nextOffset(data.next_offset, offset, 20);
      sessionId = idOf(data.session_id);
    }
    throw new Error('红果云端预约未读取完整，请稍后重试');
  }

  async function readUpcoming() {
    const upcoming = new Map();
    let offset = 0;
    let subscribeOffset = 0;
    let sessionId = '';
    for (let page = 0; page < 5; page++) {
      const data = checkResponse(await request(SUBSCRIPTIONS, {
        tab_type: 5, tab_style: 2, active_panel: 6, gender_type: 2, need_calendar_schema: 'true',
        offset, subscribe_offset: subscribeOffset, ...(sessionId ? { session_id: sessionId } : {}),
      }));
      for (const row of list(data, 'subscribe_items')) {
        if (isTrue(row.is_online)) continue;
        const entry = reservationCard(row, false, true);
        if (entry) upcoming.set(entry.reservationId, entry);
      }
      const next = Number(data.calendar_loc_info?.subscribe_offset);
      if (!isTrue(data.calendar_loc_info?.down_has_more) || !(next > subscribeOffset)) break;
      subscribeOffset = next;
      offset = Math.max(offset, Number(data.next_offset) || 0);
      sessionId = idOf(data.session_id);
    }
    return [...upcoming.values()];
  }

  const readers = new Map([
    ['favorite', () => readFavorites(false)],
    ['like', readLikes],
    ['reservation', async () => (await Promise.all([readReservations(false), readReservations(true)])).flat()],
    ['pendingReservations', () => readReservations(false)],
    ['upcoming', readUpcoming],
  ]);
  const writes = new Set();

  return {
    readFavoriteFolder,
    favoriteFolders() {
      return latestFavoriteFolders.map(folder => ({ ...folder }));
    },
    async read(kind) {
      if (!readers.has(kind)) throw new Error('无效的账号列表');
      return readers.get(kind)();
    },
    async change({ kind, seriesId, episodeId, reservationId, value, online = false, reservationSeries = false, action = '', targetFolderId = '' }) {
      const movingFolder = kind === 'favorite' && action === 'moveFolder';
      const fromSeries = kind === 'reservation' && reservationSeries === true;
      const removeReleased = kind === 'reservation' && online === true;
      const reservationKey = removeReleased ? reservationId || seriesId : reservationId;
      if (movingFolder) {
        const normalizedFolderId = String(targetFolderId || '').trim();
        if (!isId(seriesId) || (normalizedFolderId && !isId(normalizedFolderId))) {
          throw new Error('收藏夹移动参数无效');
        }
        if (writes.has('favorite')) throw new Error('账号操作正在处理或类型无效');
        writes.add('favorite');
        try {
          const previousItems = await readFavorites();
          const row = previousItems.find(item => item.id === seriesId) || null;
          if (!row) throw new Error('该剧尚未加入云端收藏，无法移动收藏夹');
          if (normalizedFolderId && !latestFavoriteFolders.some(folder => folder.id === normalizedFolderId)) {
            throw new Error('目标收藏夹不存在，请刷新后重试');
          }
          const currentMemberships = Array.isArray(row.folderMemberships) ? row.folderMemberships : [];
          const currentFolderIds = [...new Set(currentMemberships.map(m => String(m.folderId || '')).filter(isId))];
          const toRemove = currentMemberships.filter(m => isId(String(m.folderId || '')) && String(m.folderId) !== normalizedFolderId);
          const needAdd = !!normalizedFolderId && !currentFolderIds.includes(normalizedFolderId);
          const needEnsureShelf = !normalizedFolderId && row.onShelf !== true;
          if (!toRemove.length && !needAdd && !needEnsureShelf) {
            return { entry: row, items: previousItems };
          }
          let writeError = null;
          const runFolderWrite = async (targetPath, payloadBody) => {
            try {
              checkResponse(await request(targetPath, {}, payloadBody), ['0']);
            } catch (error) {
              if (error?.status === 401) throw error;
              writeError ||= error;
            }
          };
          if (needEnsureShelf) {
            await runFolderWrite(FAVORITE_WRITE, {
              is_cancelled: false,
              update_bookshelf_video_list: [{
                book_id: seriesId, book_type: Math.max(1, Math.floor(Number(row.bookType) || 2)), modify_time: now(), video_shelf_operate_type: 0,
              }],
              shark_extra: {
                enter_from: 'MainFragmentActivity', previous_page: '',
                page_list: 'MainFragmentActivity', is_active_behavior: 'true', inactive_type: '0',
              },
            });
          }
          if (needAdd) {
            const targetItemId = String(row.itemId || seriesId);
            await runFolderWrite(FAVORITE_FOLDER_ITEM_WRITE, {
              operators: [{
                operate_type: 1,
                item_id: targetItemId,
                folder_id: JSON.rawJSON(normalizedFolderId),
                book_type: Math.max(1, Math.floor(Number(row.bookType) || 2)),
                content_type: Math.max(1, Math.floor(Number(row.contentType) || 1)),
              }],
            });
          }
          if (toRemove.length) {
            const grouped = new Map();
            for (const membership of toRemove) {
              const targetItemId = String(membership.itemId || row.itemId || seriesId);
              const fid = String(membership.folderId || '');
              if (!isId(targetItemId) || !isId(fid)) continue;
              const bucket = grouped.get(targetItemId) || { ids: [], meta: membership };
              if (!bucket.ids.includes(fid)) bucket.ids.push(fid);
              grouped.set(targetItemId, bucket);
            }
            for (const [targetItemId, { ids, meta }] of grouped) {
              await runFolderWrite(FAVORITE_FOLDER_ITEM_WRITE, {
                operators: ids.map(fid => ({
                  operate_type: 2,
                  item_id: targetItemId,
                  folder_id: JSON.rawJSON(fid),
                  book_type: Math.max(1, Math.floor(Number(meta.bookType ?? row.bookType) || 2)),
                  content_type: Math.max(1, Math.floor(Number(meta.contentType ?? row.contentType) || 1)),
                })),
              });
            }
          }
          const removedIds = new Set(toRemove.map(m => String(m.folderId || '')).filter(isId));
          for (const wait of [0, 700, 1600]) {
            if (wait) await delay(wait, undefined, { signal });
            const confirmedItems = await readFavorites();
            const confirmedRow = confirmedItems.find(item => item.id === seriesId) || null;
            const confirmedFolderIds = Array.isArray(confirmedRow?.folderIds) ? confirmedRow.folderIds.map(String) : [];
            const confirmed = normalizedFolderId
              ? (!!confirmedRow && confirmedFolderIds.includes(normalizedFolderId)
                && [...removedIds].every(fid => !confirmedFolderIds.includes(fid)))
              : (confirmedRow?.onShelf === true && confirmedFolderIds.length === 0);
            if (confirmed) return { entry: confirmedRow, items: confirmedItems };
          }
          throw writeError || new Error('红果云端尚未确认收藏夹移动，请刷新后重试');
        } finally {
          writes.delete('favorite');
        }
      }
      if (typeof value !== 'boolean' || (kind === 'reservation'
        ? typeof online !== 'boolean' || (removeReleased && value) || !isId(reservationKey)
          || (fromSeries && (online || !isId(seriesId)))
        : !isId(seriesId) || (kind === 'like' && !isId(episodeId)))) throw new Error('账号操作的剧集或分集编号无效');
      const settings = {
        favorite: {
          read: readShelf, matches: row => row.id === seriesId, path: FAVORITE_WRITE,
          body: () => ({
            is_cancelled: false,
            update_bookshelf_video_list: [{
              book_id: seriesId, book_type: 2, modify_time: now(), video_shelf_operate_type: value ? 0 : 1,
              ...(!value ? { group_name: '' } : {}),
            }],
            ...(value ? { shark_extra: { enter_from: 'MainFragmentActivity', previous_page: '',
              page_list: 'MainFragmentActivity', is_active_behavior: 'true', inactive_type: '0' } } : {}),
          }),
        },
        like: {
          read: readLikes, matches: row => row.id === seriesId && row.episodeId === episodeId, path: LIKE_WRITE,
          body: () => ({
            action_category: 1, action_reason_remark: 'like_click', action_type: value ? 3 : 4,
            object_id: episodeId, object_type: 6,
            business_param: { book_id: 0, has_aigc_content: false, modify_count: 0, video_id: seriesId,
              shark_param: { enter_from: 'MainFragmentActivity', previous_page: '', page_list: 'MainFragmentActivity' } },
          }),
        },
        reservation: {
          read: () => readReservations(online),
          matches: row => (removeReleased ? row.reservationId || row.id : row.reservationId) === reservationKey
            || (fromSeries && (row.id === seriesId || row.reservationId === seriesId)),
          path: removeReleased ? RESERVATION_REMOVE : RESERVATION_WRITE,
          body: row => removeReleased ? {
            item_id: [row.reservationId || row.id], is_online: true,
            all_select: false, not_del_item_id: [], tab_type: 13,
          } : {
            item_id: JSON.rawJSON(fromSeries ? seriesId : reservationId), item_type: 1, op_type: value ? 1 : 2, wish_list_all_del: 0,
            shark_param: { enter_from: 'BulletActivity', previous_page: 'MainFragmentActivity',
              page_list: 'MainFragmentActivity,BulletActivity' },
          },
        },
      };
      if (!Object.hasOwn(settings, kind) || writes.has(kind)) throw new Error('账号操作正在处理或类型无效');
      const { read, matches, path, body } = settings[kind];
      const result = items => ({
        entry: items.find(matches) || null,
        ...(kind !== 'reservation' ? { items } : !online ? { pendingItems: items } : {}),
      });
      writes.add(kind);
      try {
        if (kind === 'favorite') {
          const previousItems = await readFavorites();
          const row = previousItems.find(matches) || null;
          if (value ? row?.onShelf === true : !row) {
            return { entry: row, items: previousItems };
          }
          let writeError = null;
          const runFavoriteWrite = async (targetPath, payloadBody) => {
            try {
              checkResponse(await request(targetPath, {}, payloadBody), ['0']);
            } catch (error) {
              if (error?.status === 401) throw error;
              writeError ||= error;
            }
          };
          if (value) {
            await runFavoriteWrite(FAVORITE_WRITE, body(row));
          } else {
            if (row.onShelf) await runFavoriteWrite(FAVORITE_WRITE, body(row));
            // 取消云端收藏时，同时把该剧从其所属的所有官方收藏夹移除。
            const folderItems = new Map();
            for (const membership of row.folderMemberships || []) {
              const targetItemId = String(membership.itemId || row.itemId || seriesId);
              if (!isId(targetItemId) || !isId(String(membership.folderId || ''))) continue;
              const listEntry = folderItems.get(targetItemId) || { ids: [], meta: membership };
              if (!listEntry.ids.includes(String(membership.folderId))) listEntry.ids.push(String(membership.folderId));
              folderItems.set(targetItemId, listEntry);
            }
            for (const [targetItemId, { ids, meta }] of folderItems) {
              await runFavoriteWrite(FAVORITE_FOLDER_ITEM_WRITE, {
                operators: ids.map(fid => ({
                  operate_type: 2,
                  item_id: targetItemId,
                  folder_id: JSON.rawJSON(fid),
                  book_type: Math.max(1, Math.floor(Number(meta.bookType ?? row.bookType) || 2)),
                  content_type: Math.max(1, Math.floor(Number(meta.contentType ?? row.contentType) || 1)),
                })),
              });
            }
          }
          for (const wait of [0, 700, 1600]) {
            if (wait) await delay(wait, undefined, { signal });
            const confirmedItems = await readFavorites();
            const confirmedRow = confirmedItems.find(matches) || null;
            if (value ? confirmedRow?.onShelf === true : !confirmedRow) {
              return { entry: confirmedRow, items: confirmedItems };
            }
          }
          throw writeError || new Error('红果云端尚未确认该操作，请刷新后重试');
        }
        const previous = result(await read());
        if (!!previous.entry === value) return previous;
        checkResponse(await request(path, {}, body(previous.entry)), kind === 'like' ? ['0', '101045', '101046'] : ['0']);
        for (const wait of [0, 700, 1600]) {
          if (wait) await delay(wait, undefined, { signal });
          const confirmed = result(await read());
          if (!!confirmed.entry === value) return confirmed;
        }
        throw new Error('红果云端尚未确认该操作，请刷新后重试');
      } finally {
        writes.delete(kind);
      }
    },
  };
}

module.exports = {
  createAccountLibrary, ID_FIELDS,
  LIBRARY_READ_PATHS: [FAVORITES_LIST, FAVORITES, LIKES, SUBSCRIPTIONS],
  LIBRARY_FOLDER_PATHS: [FAVORITE_FOLDERS_LIST, FAVORITE_FOLDERS_DETAIL, FAVORITE_FOLDER_ITEM_WRITE],
  LIBRARY_WRITE_PATHS: [FAVORITE_WRITE, LIKE_WRITE, RESERVATION_WRITE, RESERVATION_REMOVE],
  LIBRARY_GZIP_PATHS: [RESERVATION_WRITE, RESERVATION_REMOVE],
};
