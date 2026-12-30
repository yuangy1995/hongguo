const { requestJson, signedAccountRequest } = require('./app-source');
const { getPlaybackDevice } = require('./playback-device');
const { seasonTitle } = require('./watch-history');

const SERIES_SEASONS_PATH = '/reading/bookapi/plan/v';
const validId = value => typeof value === 'string' && /^[1-9]\d{0,29}$/.test(value);
const exactId = value => typeof value === 'string' ? value
  : Number.isSafeInteger(value) ? String(value) : '';
const text = value => typeof value === 'string' ? value.trim() : '';
const flag = value => [true, 1, '1', 'true'].includes(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const normalizeTitleKey = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

function extractSearchBaseTitle(rawTitle) {
  const value = text(rawTitle);
  const match = value.match(/^(.*?)\s*(?:(?:第)?[一二三四五六七八九十百零两\d]+[季部]|[（(](?:第)?[一二三四五六七八九十百零两\d]+(?:[季部])?[）)]|season\s*\d+)$/i);
  return match ? match[1].replace(/[\s:：\-—·/_、,，]+$/u, '').trim() : '';
}

function parseSeriesSeasons(payload, seriesId) {
  // 红果对没有系列的剧固定返回 101116 且不带数据。
  if ((payload?.code === 101116 || payload?.code === '101116') && payload.data == null) return [];
  if (payload?.code !== 0 && payload?.code !== '0') throw new Error('红果未确认系列剧查询，请稍后重试。');
  if (payload.data == null) return [];
  if (!Array.isArray(payload.data)) throw new Error('官方系列剧列表格式已变化。');
  const lists = [];
  for (const block of payload.data) {
    if (!object(block)) throw new Error('官方系列剧列表格式已变化。');
    if (block.video_data == null) continue;
    if (!Array.isArray(block.video_data)) throw new Error('官方系列剧列表格式已变化。');
    const seasons = new Map();
    for (const row of block.video_data) {
      if (!object(row)) throw new Error('官方系列剧列表格式已变化。');
      const detail = { ...row, ...row.video_detail };
      const seriesId = exactId(detail.series_id_str || detail.series_id);
      const title = text(detail.title) || text(detail.series_title);
      if (!validId(seriesId) || !title || seasons.has(seriesId)) continue;
      const label = Array.isArray(detail.secondary_info_list)
        ? detail.secondary_info_list.map(item => text(item?.content).replace(/\s+/g, '')).find(item => /^第[1-9]\d*季$/.test(item))
        : undefined;
      const index = Number(detail.season_index);
      const season = Number.isSafeInteger(index) && index > 0 ? index : label ? Number(label.slice(1, -1)) : null;
      const firstVideo = exactId(detail.first_vid_str || detail.first_vid || detail.vid_str || detail.vid);
      const episodeCount = Number(detail.episode_cnt ?? detail.episode_count);
      const subscription = detail.subscribe_item;
      const upcoming = object(subscription) || !validId(firstVideo) || !(episodeCount > 0);
      const itemId = exactId(subscription?.item_id_str || subscription?.item_id);
      seasons.set(seriesId, {
        series_id: seriesId,
        series_title: title,
        season: Number.isSafeInteger(season) && season > 0 ? season : null,
        playable: !upcoming && !flag(detail.disable_play),
        upcoming,
        ...(upcoming && validId(itemId) ? { reservationId: itemId } : {}),
      });
    }
    if (seasons.size) {
      lists.push({
        seasons,
        isSeriesBlock: text(block.cell_name) === '系列剧' || Number(block.show_type) === 547,
      });
    }
  }
  const matched = seriesId ? lists.find(entry => entry.seasons.has(seriesId)) : lists[0];
  if (matched) return [...matched.seasons.values()];
  // 当前预约季已从官方系列中被下架/移除时，红果仍会返回所属唯一官方「系列剧」区块（含其余在线季）。
  const officialBlocks = lists.filter(entry => entry.isSeriesBlock);
  if (officialBlocks.length === 1) {
    const recovered = [...officialBlocks[0].seasons.values()];
    Object.defineProperty(recovered, 'currentMissing', { value: true });
    return recovered;
  }
  if (lists.length) throw new Error('官方系列剧列表未包含当前剧集，请稍后重试。');
  return [];
}

function sortSeasonEntries(items) {
  return [...items].sort((left, right) => {
    const ls = Number.isSafeInteger(left?.season) && left.season > 0 ? left.season : Number.MAX_SAFE_INTEGER;
    const rs = Number.isSafeInteger(right?.season) && right.season > 0 ? right.season : Number.MAX_SAFE_INTEGER;
    if (ls !== rs) return ls - rs;
    return 0;
  });
}

async function resolveMissingSeriesSeasons({
  seriesId,
  officialResults = [],
  title = '',
  upcoming = false,
  reservationId = '',
  suspectedDelisted = false,
  fetchSeasons = fetchHongguoSeriesSeasons,
  searchApp = null,
} = {}) {
  const sid = exactId(seriesId);
  const baseResults = Array.isArray(officialResults) ? officialResults : [];
  if (baseResults.length > 0 && !baseResults.currentMissing) {
    return { results: baseResults };
  }
  if (baseResults.length > 0 && baseResults.currentMissing) {
    return { results: baseResults, currentStatus: 'suspected_delisted' };
  }

  const rawTitle = text(title);
  const parsedTitle = rawTitle ? seasonTitle(rawTitle) : null;
  const baseQuery = rawTitle ? extractSearchBaseTitle(rawTitle) : '';
  const baseKey = parsedTitle?.explicit && !parsedTitle.invalid ? normalizeTitleKey(parsedTitle.base) : '';
  if (!parsedTitle?.explicit || baseKey.length < 2 || !baseQuery || typeof searchApp !== 'function') {
    return {
      results: [],
      ...(suspectedDelisted ? { currentStatus: 'suspected_delisted' } : {}),
    };
  }

  let searchHits = [];
  try {
    const searched = await searchApp(baseQuery, { deadline: Date.now() + 8000 });
    searchHits = Array.isArray(searched?.results) ? searched.results : [];
  } catch {
    return {
      results: [],
      ...(suspectedDelisted ? { currentStatus: 'suspected_delisted' } : {}),
    };
  }

  const selfHit = searchHits.find(item => exactId(item?.series_id) === sid) || null;
  const strictHits = searchHits.filter(item => {
    const itemId = exactId(item?.series_id);
    const itemTitle = text(item?.series_title);
    if (!validId(itemId) || !itemTitle) return false;
    if (itemId === sid) return true;
    const candidateParsed = seasonTitle(itemTitle);
    return !candidateParsed.invalid && normalizeTitleKey(candidateParsed.base) === baseKey;
  });

  const playableSeed = strictHits.find(item => exactId(item?.series_id) !== sid && !item?.upcoming) || null;
  const merged = new Map();
  const put = entry => {
    if (!entry || !validId(entry.series_id) || !text(entry.series_title) || merged.has(entry.series_id)) return;
    merged.set(entry.series_id, entry);
  };

  if (playableSeed) {
    try {
      const seedSeasons = await fetchSeasons(exactId(playableSeed.series_id));
      for (const season of seedSeasons || []) put(season);
    } catch {
      // 官方系列接口失败时退回使用已通过严格同名校验的搜索结果
    }
  }

  for (const hit of strictHits) {
    const hitId = exactId(hit.series_id);
    if (hitId === sid) continue;
    const hitTitle = text(hit.series_title);
    const hitParsed = seasonTitle(hitTitle);
    const hitUpcoming = hit.upcoming === true;
    put({
      series_id: hitId,
      series_title: hitTitle,
      season: hitParsed.season > 0 ? hitParsed.season : null,
      playable: !hitUpcoming,
      upcoming: hitUpcoming,
      ...(hitUpcoming && validId(hitId) ? { reservationId: hitId } : {}),
    });
  }

  if (selfHit && merged.size > 0) {
    const selfUpcoming = selfHit.upcoming === true || upcoming === true;
    const resId = validId(reservationId) ? reservationId : (selfUpcoming && validId(sid) ? sid : '');
    put({
      series_id: sid,
      series_title: text(selfHit.series_title) || rawTitle,
      season: parsedTitle.season > 0 ? parsedTitle.season : null,
      playable: !selfUpcoming,
      upcoming: selfUpcoming,
      ...(selfUpcoming && resId ? { reservationId: resId } : {}),
    });
  }

  const results = sortSeasonEntries(merged.values());
  const missingFromPlatform = !selfHit && (suspectedDelisted || (upcoming && results.length > 0));
  return {
    results,
    ...(missingFromPlatform ? { currentStatus: 'suspected_delisted' } : {}),
    ...(results.length > 0 ? { fallbackMatched: true } : {}),
  };
}

async function fetchHongguoSeriesSeasons(seriesId, { request = requestJson, identity = getPlaybackDevice } = {}) {
  if (!validId(seriesId)) throw new Error('剧集编号无效。');
  const deadline = Date.now() + 18000;
  const signal = AbortSignal.timeout(18000);
  const device = await identity(request);
  const params = {
    scene: 10, from: 'single_col_same_ip_series', offset: 0, limit: 0,
    total_chapter_num: 0, current_chapter_num: 0, post_id: 0, is_horizontal_screen: 'false',
    bookstore_tab: 0, bookstore_tab_type: 0, book_id: seriesId, filter_ids: seriesId,
  };
  const signed = signedAccountRequest(SERIES_SEASONS_PATH, params, device);
  const payload = await request(signed.url, {
    method: 'GET', headers: signed.headers,
    preserveLargeIntegerFields: ['series_id', 'vid', 'first_vid', 'item_id'],
  }, deadline, signal);
  return parseSeriesSeasons(payload, seriesId);
}

module.exports = { fetchHongguoSeriesSeasons, parseSeriesSeasons, resolveMissingSeriesSeasons };
