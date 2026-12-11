const { normalizeCoverUrl } = require('./cover-url');

function totalEpisodes(series) {
  return Math.max(Number(series?.total) || 0, series?.episodes?.length || 0);
}

function isWatched(record) {
  return record && (record.watched === true || Number(record.currentTime) > 0)
    && Number.isFinite(record.updatedAt) && Number.isInteger(record.vid_index) && record.vid_index > 0;
}

function listHistory(series, playback) {
  const watched = series.filter(item => isWatched(playback[item.series_id]));
  const latestByFamily = new Map();
  for (const item of watched) {
    const key = familyKey(item);
    if (key) latestByFamily.set(key, Math.max(latestByFamily.get(key) || 0, seasonOf(item)));
  }
  return watched.map(item => {
    const record = playback[item.series_id];
    const total = Math.max(totalEpisodes(item), record.knownTotal || 0);
    const family = familyKey(item), season = seasonOf(item);
    const episode = playbackEpisode(item, record);
    const finalEpisode = item.episodes?.find(entry => Number(entry.vid_index) === total);
    return {
      series_id: item.series_id, series_title: item.series_title, cover: normalizeCoverUrl(item.cover),
      total, completed: total > 0 && (record.completedEpisodeId
        ? !!finalEpisode && String(finalEpisode.vid) === record.completedEpisodeId
        : record.completedEpisode === total),
      vid_index: episode?.vid_index || record.vid_index, episode_id: record.episode_id || episode?.vid || '',
      currentTime: record.currentTime, updatedAt: record.updatedAt,
      unreadEpisodes: record.unreadEpisodes || 0, sequels: [], unreadSequelIds: [], similarSeries: [],
      hasUpdates: (record.unreadEpisodes || 0) > 0,
      family, season, isLatestSeason: !family || season === latestByFamily.get(family),
      hasHigherSeason: !!family && season < latestByFamily.get(family),
      lastCheckedAt: record.lastCheckedAt || 0, lastCheckError: record.lastCheckError || '',
      lastEpisodeCheckError: record.lastEpisodeCheckError || '', lastSequelCheckError: '',
    };
  }).sort((a, b) => b.updatedAt - a.updatedAt);
}

function playbackEpisode(series, record) {
  return series?.episodes?.find(episode => record.episode_id
    ? String(episode.vid) === record.episode_id : Number(episode.vid_index) === record.vid_index);
}

function bindPlaybackEpisodes(record, series) {
  const episode = playbackEpisode(series, record);
  const completed = !record.completedEpisodeId && Number.isInteger(record.completedEpisode)
    ? playbackEpisode(series, { vid_index: record.completedEpisode }) : null;
  return { ...record,
    ...(episode?.vid && !record.episode_id ? { episode_id: String(episode.vid) } : {}),
    ...(completed?.vid ? { completedEpisodeId: String(completed.vid) } : {}) };
}

function recordPlayback(previous, series, index, time, now = Date.now(), metadata = {}) {
  if (!Number.isInteger(index) || index < 1 || !Number.isFinite(time) || time < 0) throw new Error('无效的播放进度');
  const episodeId = typeof metadata?.episodeId === 'string' ? metadata.episodeId : '';
  const episode = playbackEpisode(series, { episode_id: episodeId, vid_index: index });
  if (episodeId && (!episode || episode.locked)) throw new Error('播放分集已变化，请重新打开剧集');
  const currentIndex = Number(episode?.vid_index) || index;
  const baseline = previous?.knownTotal ?? totalEpisodes(series);
  const duration = metadata?.duration;
  const completed = metadata?.ended === true && Number.isFinite(duration) && duration > 0
    && time >= duration - Math.min(1, duration * 0.01) && time <= duration + 1
    && currentIndex === Math.max(totalEpisodes(series), baseline, Number(previous?.completedEpisode) || 0);
  return { ...previous, vid_index: currentIndex, episode_id: String(episode?.vid || ''),
    currentTime: time, updatedAt: now, watched: true,
    ...(completed ? { completedEpisode: currentIndex, completedEpisodeId: String(episode?.vid || '') } : {}),
    knownTotal: baseline, acknowledgedTotal: previous?.acknowledgedTotal ?? baseline };
}

function applyEpisodeUpdate(record, oldSeries, freshSeries, now = Date.now()) {
  const baseline = Math.max(Number(record.knownTotal) || 0, totalEpisodes(oldSeries));
  const knownTotal = Math.max(baseline, totalEpisodes(freshSeries));
  const acknowledgedTotal = record.acknowledgedTotal ?? baseline;
  return { ...bindPlaybackEpisodes(record, oldSeries), knownTotal, acknowledgedTotal,
    unreadEpisodes: Math.max(0, knownTotal - acknowledgedTotal), lastCheckedAt: now,
    lastEpisodeCheckError: '', lastCheckError: '' };
}

const SEASON_TITLE_CACHE = new Map();
const SEASON_TITLE_CACHE_LIMIT = 2048;

function rememberSeasonTitle(key, result) {
  const frozen = Object.freeze(result);
  SEASON_TITLE_CACHE.set(key, frozen);
  if (SEASON_TITLE_CACHE.size > SEASON_TITLE_CACHE_LIMIT) {
    SEASON_TITLE_CACHE.delete(SEASON_TITLE_CACHE.keys().next().value);
  }
  return frozen;
}

function seasonTitle(title) {
  const rawKey = typeof title === 'string' ? title : String(title || '');
  const cached = SEASON_TITLE_CACHE.get(rawKey);
  if (cached) return cached;
  const text = rawKey.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const match = text.match(/^(.*?)(?:(?:第)?([一二三四五六七八九十百零两\d]+)[季部]|[（(](?:第)?([一二三四五六七八九十百零两\d]+)(?:[季部])?[）)]|season(\d+))$/i);
  if (!match) return rememberSeasonTitle(rawKey, { base: text, season: 1, explicit: false });
  const value = match[2] || match[3] || match[4];
  let season = Number(value);
  if (!Number.isFinite(season)) {
    const digits = {零:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
    let n = 0, digit = 0;
    for (const char of value) {
      if (char === '十' || char === '百') { n += (digit || 1) * (char === '十' ? 10 : 100); digit = 0; }
      else digit = digits[char] || 0;
    }
    season = /[十百]/.test(value) ? n + digit : Number([...value].map(char => digits[char]).join(''));
  }
  // Bare bracket numbers can be years or other title metadata; accept only modest season numbers.
  if (match[3] && season > 99) return rememberSeasonTitle(rawKey, { base: text, season: 1, explicit: false });
  if (!Number.isSafeInteger(season) || season < 1) return rememberSeasonTitle(rawKey, { base: text, season: 1, explicit: false, invalid: true });
  return rememberSeasonTitle(rawKey, { base: match[1], season, explicit: true });
}

function sourceOf(id) {
  if (/^\d{6,30}$/.test(id)) return 'hongguo';
  if (/^xifan:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+$/.test(id)) return 'xifan';
  if (/^hema:\d+$/.test(id)) return 'hema';
  return null;
}

function officialMember(series) {
  return series?.officialSeasons?.find(item => item.series_id === String(series.series_id));
}

function setOfficialSeasons(registry, seriesId, members) {
  if (!members.some(member => member.series_id === seriesId)) return false;
  const ids = new Set(members.map(member => member.series_id));
  let changed = false;
  for (const entry of registry) {
    if (!ids.has(String(entry.series_id)) || JSON.stringify(entry.officialSeasons) === JSON.stringify(members)) continue;
    entry.officialSeasons = members;
    changed = true;
  }
  return changed;
}

function familyKey(series) {
  const source = sourceOf(String(series?.series_id || ''));
  if (source === 'hongguo') {
    if (!officialMember(series)?.season) return '';
    const first = [...series.officialSeasons].filter(member => member.season)
      .sort((a, b) => a.season - b.season || a.series_id.localeCompare(b.series_id))[0];
    return first ? `hongguo-series:${first.series_id}` : '';
  }
  const parsed = seasonTitle(series?.series_title);
  if (!source || !parsed.base || parsed.invalid) return '';
  return `${source}\u0000${parsed.base}`;
}

function seasonOf(series) {
  if (sourceOf(String(series?.series_id || '')) === 'hongguo') return officialMember(series)?.season || 0;
  const parsed = seasonTitle(series?.series_title);
  return parsed.invalid ? 0 : parsed.season;
}

function acknowledge(record, snapshot) {
  const knownTotal = record.knownTotal || 0;
  const visibleTotal = snapshot ? Number(snapshot.total) || 0 : knownTotal;
  const acknowledgedTotal = Math.max(record.acknowledgedTotal || 0, Math.min(knownTotal, visibleTotal));
  return { ...record, acknowledgedTotal, unreadEpisodes: Math.max(0, knownTotal - acknowledgedTotal) };
}

module.exports = { listHistory, recordPlayback, applyEpisodeUpdate, bindPlaybackEpisodes, playbackEpisode, seasonTitle, sourceOf, familyKey, seasonOf, setOfficialSeasons, acknowledge };
