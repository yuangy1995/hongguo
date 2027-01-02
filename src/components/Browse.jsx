import * as i18n from '../i18n';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import useDialogKeyboard from './useDialogKeyboard';
import './Browse.css';
import useMediaSources from './useMediaSources';
import { mediaSourceLabel } from './mediaSourcesModel.mjs';
import { Calendar, Film, RefreshCw, Download, Play, Check, X, Search, Link2 } from './icons';
import { isSubmitKey, parseEpisodeRange } from './episodeRange';
import { rememberCatalogTitles } from '../searchHistory';
import { RollingNumber, SoftCardStack, useSkin } from './SoftControls';
import { chooseBalancedBrowseColumns, computeNaturalBrowseColumns, posterScaleForSize } from './browseGridColumns.mjs';
import SeriesQuickActions from './SeriesQuickActions';
import {
  formatRatingText,
  formatRatingCountText,
  formatHeatText,
  formatFavoriteText,
  formatPlayCountText,
  formatEpisodeText,
  mergeSeriesMetrics,
  patchCardPublicMetrics,
} from './seriesMetrics.mjs';
import RandomDrama from './RandomDrama';
import HongguoDownload from './HongguoDownload';
import NewDramas from './NewDramas';

const { t, useLanguage } = i18n;
const tc = text => (typeof i18n.tc === 'function' ? i18n.tc(text) : text);
const translateMetric = text => (typeof i18n.translateMetric === 'function' ? i18n.translateMetric(text) : t(text));

const PAGE_CACHE_TTL_MS = 60_000;
const LIST_TIMEOUT_MS = 25_000;
const PAGE_CACHE_KEY = 'hongguo.catalog.page.v1';
const PAGE_CACHE_METRICS_VERSION = 2;
const CATALOG_CHANNEL_KEY = 'hongguo.catalog.channel.v1';
const PAGE_CACHE_MAX = 8;
const PAGE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const isRankingCategory = slug => typeof slug === 'string' && (slug.startsWith('hot-') || slug === 'new-drama-rank');

function sanitizeCachedEntry(entry) {
  if (Number(entry.metricsVersion) >= PAGE_CACHE_METRICS_VERSION) return entry;
  let isLegacyAppCategory = false;
  try {
    const parsedKey = JSON.parse(entry.key);
    if (Array.isArray(parsedKey) && parsedKey[0] === 'hongguo' && parsedKey[1] === 'app' && !isRankingCategory(parsedKey[2])) {
      isLegacyAppCategory = true;
    }
  } catch (_) {}
  if (!isLegacyAppCategory) return entry;
  return {
    ...entry,
    results: entry.results.map(item => {
      if (!item || typeof item !== 'object' || !Object.hasOwn(item, 'rating')) return item;
      const copy = { ...item };
      delete copy.rating;
      return copy;
    }),
  };
}

function ContinueWatching({ active }) {
  const [record, setRecord] = useState(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const openingRef = useRef(false);

  useEffect(() => {
    if (!active) return;
    let current = true;
    window.electronAPI.getWatchHistory?.().then(result => {
      if (current) setRecord(result?.results?.find(item => !item.completed) || null);
    }).catch(() => { if (current) setRecord(null); });
    return () => { current = false; };
  }, [active]);

  if (!record) return null;
  const seconds = Math.max(0, Math.floor(record.currentTime || 0));
  const position = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return <section className="browse-continue" aria-label={t("继续观看")}>
    <span className="browse-continue-cover">
      {record.cover && <img src={record.cover} alt="" onError={event => { event.currentTarget.hidden = true; }} />}
      <Play size={17} />
    </span>
    <div className="browse-continue-copy">
      <span>{t("继续观看")}</span>
      <strong>{tc(record.series_title)}</strong>
      <small>{t("第 {0} 集", [record.vid_index])}{record.total > 0 && t(" / 共 {0} 集", [record.total])} · {position}</small>
    </div>
    <button className="btn btn-primary" disabled={opening || !active} onClick={async () => {
      if (openingRef.current) return;
      openingRef.current = true;
      setOpening(true); setError('');
      try {
        const result = await window.electronAPI.playSeries({ seriesId: record.series_id, vidIndex: record.vid_index, resume: true });
        if (!result?.success) throw new Error(result?.error || '打开播放器失败，请重试');
      } catch (failure) { setError(failure.message); }
      finally { openingRef.current = false; setOpening(false); }
    }}><Play size={15} />{t(opening ? "正在打开…" : "继续观看")}</button>
    {error && <p className="browse-continue-error" role="alert">{t(error)}</p>}
  </section>;
}

function readPageCacheFile() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const parsed = JSON.parse(localStorage.getItem(PAGE_CACHE_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - PAGE_CACHE_MAX_AGE_MS;
    return parsed.filter(entry => entry && typeof entry.key === 'string' && Array.isArray(entry.results)
      && Number(entry.savedAt) >= cutoff).slice(0, PAGE_CACHE_MAX).map(sanitizeCachedEntry);
  } catch (_) { return []; }
}

function readPersistedPage(key) {
  return readPageCacheFile().find(entry => entry.key === key) || null;
}

function writePersistedPage(key, page) {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = readPageCacheFile().filter(entry => entry.key !== key);
    entries.unshift({ key, ...page, metricsVersion: PAGE_CACHE_METRICS_VERSION });
    localStorage.setItem(PAGE_CACHE_KEY, JSON.stringify(entries.slice(0, PAGE_CACHE_MAX)));
  } catch (_) { /* quota or disabled storage: memory cache still works */ }
}

/**
 * Browse —— 分类淘剧
 *
 * 数据链路：
 *   独立来源目录 -> 卡片(series_id/剧名/封面/集数/标签)
 *   点卡片 -> 复用 search-resolve 拉全集并写入短剧档案
 *         -> 复用 get-series-episodes 拿到每集「已下载/下载中/未下载」状态
 *         -> 跳播放器 或 走既有批量下载
 */
function Browse({ onNavigate, active = true, searchRequest = null, accountLibrary = null }) {
  useLanguage();
  const skin = useSkin();
  const [browseMode, setBrowseMode] = useState('catalog'); // 'catalog' | 'new-dramas' | 'search' | 'input'
  const [searchTabRequest, setSearchTabRequest] = useState(null);
  const openSearch = (tab = 'search') => {
    const targetTab = tab === 'input' ? 'input' : 'search';
    setBrowseMode(targetTab);
    setSearchTabRequest({ tab: targetTab, ts: Date.now() });
  };
  useEffect(() => {
    if (!searchRequest?.ts) return;
    if (searchRequest.tab === 'new-dramas') {
      setBrowseMode('new-dramas');
      return;
    }
    openSearch(searchRequest.tab === 'input' ? 'input' : 'search');
  }, [searchRequest?.ts, searchRequest?.tab]);
  const [stackIndex, setStackIndex] = useState(0);
  const [randomMode, setRandomMode] = useState(false);
  const [randomRefresh, setRandomRefresh] = useState(0);
  const [source, setSource] = useState('hongguo');
  const [catalogChannel, setCatalogChannel] = useState(() => {
    try { return localStorage.getItem(CATALOG_CHANNEL_KEY) === 'web' ? 'web' : 'app'; }
    catch (_) { return 'app'; }
  });
  const appCatalog = source === 'hongguo' && catalogChannel === 'app';
  const { sources: mediaSources, revision: sourceRevision, loading: sourcesLoading, error: sourcesError } = useMediaSources();
  const [categories, setCategories] = useState([]);
  const [category, setCategory] = useState('real-drama');
  const [genre, setGenre] = useState('');
  const [page, setPage] = useState(1);
  const [completion, setCompletion] = useState('all');

  const initialSnapshotRef = useRef(undefined);
  if (initialSnapshotRef.current === undefined) {
    initialSnapshotRef.current = readPersistedPage(JSON.stringify(['hongguo', catalogChannel, 'real-drama', '', 1]));
  }
  const initialSnapshot = initialSnapshotRef.current;
  const [results, setResults] = useState(() => initialSnapshot?.results || []);
  const [meta, setMeta] = useState(() => initialSnapshot?.meta || { total: 0, totalPages: 0, genres: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refreshNotice, setRefreshNotice] = useState('');
  const [unsupported, setUnsupported] = useState(false);
  const [sourceUrl, setSourceUrl] = useState(() => initialSnapshot?.sourceUrl || '');

  // 详情抽屉
  const [detail, setDetail] = useState(null); // { series_id, series_title, cover, episodes: [...] }
  const [pendingDetail, setPendingDetail] = useState(null);
  const [rangeInput, setRangeInput] = useState('');
  const [rangeError, setRangeError] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(new Set());
  const [submitting, setSubmitting] = useState(false);
  const detailRequest = useRef(0);
  const listRequest = useRef(0);
  const loadingRequest = useRef(0);
  const pageCache = useRef(new Map()).current;
  const discoveryPages = useRef(new Map()).current;
  const refreshFirstPage = useRef(false);
  const refreshToFirstPage = useRef(false);
  const lastSourceRevisionRef = useRef(sourceRevision);
  const viewRef = useRef(initialSnapshot
    ? { source: 'hongguo', category: 'real-drama', channel: catalogChannel, genre: '', page: 1 }
    : { source: '', category: '', channel: '', genre: '', page: 0 });
  const resultsRef = useRef(results);
  const listTimer = useRef(null);
  const gridRef = useRef(null);
  const [naturalCols, setNaturalCols] = useState(0);
  const toastTimer = useRef(null);
  const listScrollRef = useRef(null);
  resultsRef.current = results;

  const invalidateList = useCallback(() => {
    listRequest.current++;
    loadingRequest.current = 0;
    clearTimeout(listTimer.current);
    // A cleanup can invalidate a request without starting a replacement. Clear the
    // skeleton here; a subsequent loadList immediately claims the token and shows it again.
    setLoading(false);
  }, []);

  const cancelList = () => {
    invalidateList();
    loadingRequest.current = 0;
    setLoading(false);
    setError('已取消加载，可重新加载或切换分类。');
  };

  const closeDetail = useCallback(() => {
    detailRequest.current++;
    setDetail(null);
    setPendingDetail(null);
  }, []);

  useEffect(() => { if (!active) closeDetail(); }, [active, closeDetail]);

  useEffect(() => () => {
    detailRequest.current++;
    invalidateList();
    clearTimeout(toastTimer.current);
  }, [invalidateList]);

  // 已下载统计（按 series_id -> 已下载集数）
  const [downloadedMap, setDownloadedMap] = useState({});
  const [toast, setToast] = useState(null);

  const showToast = useCallback((text, type = 'success') => {
    setToast({ text, type });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);

  const loadDownloadedMap = useCallback(async (visibleIds, cancelled) => {
    try {
      const res = await window.electronAPI.getSeriesProgress();
      if (!res?.success || cancelled()) return;
      const map = { ...(res.progress || {}) };
      setDownloadedMap(map);
      const known = new Set(visibleIds.map(String));
      for (const seriesId of res.pending || []) {
        if (!known.has(String(seriesId))) continue;
        const warmed = await window.electronAPI.warmSeriesProgress(seriesId);
        if (cancelled()) return;
        if (!warmed?.success) continue;
        map[String(seriesId)] = warmed.progress;
        setDownloadedMap({ ...map });
      }
    } catch (_) {}
  }, []);

  const loadCategories = useCallback(async () => {
    try {
      const list = await window.electronAPI.browseCategories();
      if (Array.isArray(list) && list.length) {
        setCategories(list);
      }
    } catch (_) {}
  }, []);

  const loadList = useCallback(
    async (cat, gen, pg, forceRefresh = false) => {
      invalidateList();
      const request = listRequest.current;
      const channel = source === 'hongguo' ? catalogChannel : '';
      const key = JSON.stringify([sourceRevision, source, channel, cat, gen, pg]);
      const persistedKey = JSON.stringify([source, channel, cat, gen, pg]);
      const queryKey = JSON.stringify([source, channel, cat, gen]);
      const previousBatch = discoveryPages.get(queryKey);
      // First-page App cards are safe to show as a stale preview; page 2+ depends on a live cursor.
      const canPersist = !source.startsWith('custom:') && (!appCatalog || pg === 1);
      let cached = pageCache.get(key);
      if (!cached && canPersist) {
        cached = readPersistedPage(persistedKey);
        if (cached) pageCache.set(key, cached);
      }
      const sameView = viewRef.current.source === source && viewRef.current.category === cat && viewRef.current.channel === channel;
      const sameQuery = sameView && viewRef.current.genre === gen;
      const samePage = viewRef.current.page === pg;
      const resettingToFirstPage = forceRefresh && refreshToFirstPage.current;
      viewRef.current = { source, category: cat, channel, genre: gen, page: pg };
      // A stale App first page is a useful cold-start preview, but must not replace the
      // page the user is already on when refreshing another page or after an expired back.
      const useCached = cached && (!appCatalog || !sameView || samePage);
      const fallbackUrl = source === 'hongguo' && catalogChannel === 'web'
        ? `https://hongguoduanju.com/${cat === 'new-drama' || cat === 'new-drama-rank' ? 'rank/new-drama' : `${isRankingCategory(cat) ? 'rank' : 'category'}/${encodeURIComponent(cat)}`}${gen ? `/${encodeURIComponent(gen)}` : ''}${pg > 1 ? `?page=${pg}` : ''}` : '';
      setUnsupported(false);
      setError('');
      setRefreshNotice('');
      const previousResults = forceRefresh && !resettingToFirstPage && sameQuery && samePage && resultsRef.current.length
        ? resultsRef.current : null;
      // Keep the current grid during a genre/page refresh instead of replacing it with skeletons.
      if (useCached) {
        setResults(cached.results);
        setMeta({ ...cached.meta, page: pg });
        setSourceUrl(cached.sourceUrl || fallbackUrl);
      } else {
        setResults(prev => previousBatch?.results || (sameView ? prev : []));
        setMeta(prev => previousBatch?.meta || (sameView ? prev : { total: 0, totalPages: 0, genres: [] }));
        setSourceUrl(prev => sameView ? prev : fallbackUrl);
      }
      if (!forceRefresh && cached && !appCatalog && Date.now() - cached.savedAt < PAGE_CACHE_TTL_MS) {
        setLoading(false);
        return;
      }
      setLoading(true);
      // A new query or App first-page request may replace the old cursor chain even without forceRefresh.
      if ((!sameQuery && !previousBatch) || (appCatalog && (forceRefresh || pg === 1))) setMeta(prev => ({ ...prev, cursorExpired: true }));
      loadingRequest.current = request;
      listTimer.current = setTimeout(() => {
        // A cleanup can invalidate the request without starting another load (e.g. while
        // source metadata is still loading). Never leave the skeleton spinning forever.
        if (loadingRequest.current !== request) return;
        loadingRequest.current = 0;
        invalidateList();
        setLoading(false);
        setError(cached ? '刷新超时，仍显示上次片单；可重试或切换分类。' : '加载超时，请重试或切换分类。');
      }, LIST_TIMEOUT_MS);
      try {
        const res = await window.electronAPI.browseList({ source, category: cat, genre: gen, page: pg, forceRefresh,
          ...(source === 'hongguo' ? { catalogChannel } : {}), ...(appCatalog ? { catalogScope: 'browse' } : {}) });
        if (request !== listRequest.current) return;
        setSourceUrl(res?.sourceUrl || fallbackUrl);
        if (appCatalog && res?.code === 'APP_CURSOR') {
          setMeta(prev => ({ ...prev, cursorExpired: true }));
          throw new Error('分页记录已失效，请点击“刷新片单”返回第一页。');
        }
        if (!res?.success) throw new Error(res?.error || '来源暂时不可用');
        const next = {
          results: Array.isArray(res.results) ? res.results : [],
          meta: { page: pg, total: res.total || 0, totalPages: res.totalPages || 0, genres: res.genres || [], hasMore: res.hasMore === true },
          sourceUrl: res.sourceUrl || fallbackUrl,
          savedAt: Date.now(),
        };
        if (!next.results.length && (cached || previousBatch) && res.unsupported !== true) {
          throw new Error(res.emptyMessage || '来源这次没有返回片单，请稍后重试。');
        }
        rememberCatalogTitles(next.results);
        setResults(next.results);
        setMeta(next.meta);
        setSourceUrl(next.sourceUrl);
        if (next.results.length) {
          if (!isRankingCategory(cat)) {
            discoveryPages.delete(queryKey);
            discoveryPages.set(queryKey, next);
            if (discoveryPages.size > 24) discoveryPages.delete(discoveryPages.keys().next().value);
          }
          refreshToFirstPage.current = false;
          if (resettingToFirstPage) {
            setRefreshNotice(`已重新获取 ${next.results.length} 部短剧，已返回第一页。`);
          } else if (forceRefresh && previousResults) {
            const sameOrder = previousResults.length === next.results.length
              && previousResults.every((item, index) => String(item.series_id) === String(next.results[index]?.series_id));
            setRefreshNotice(sameOrder
              ? isRankingCategory(cat)
                ? `刷新完成：来源榜单顺序未变化（${next.results.length} 部）。`
                : `刷新完成：来源返回的短剧及顺序未变化（${next.results.length} 部）。`
              : `刷新完成：片单已更新（${next.results.length} 部）。`);
          }
          if (!appCatalog || pg === 1) {
            pageCache.delete(key);
            pageCache.set(key, next);
            if (canPersist) writePersistedPage(persistedKey, next);
            if (pageCache.size > 24) pageCache.delete(pageCache.keys().next().value);
          }
        } else {
          if (!appCatalog) pageCache.delete(key);
          setUnsupported(res.unsupported === true);
          setError(res.emptyMessage || '这一页没有取到内容，可重新加载或换分类。');
        }
      } catch (e) {
        if (request !== listRequest.current) return;
        setError(`${sameView && !sameQuery ? '加载失败，仍显示切换前片单' : cached ? '刷新失败，仍显示上次片单' : '加载失败'}：${e.message || '请重试'}`);
      } finally {
        if (loadingRequest.current === request) {
          loadingRequest.current = 0;
          clearTimeout(listTimer.current);
          setLoading(false);
        }
      }
    },
    [invalidateList, source, sourceRevision, catalogChannel, appCatalog, pageCache, discoveryPages]
  );

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    setStackIndex(0);
  }, [results]);

  useEffect(() => {
    if (!active || randomMode) return;
    let cancelled = false;
    void loadDownloadedMap(results.map(item => item.series_id), () => cancelled);
    return () => { cancelled = true; };
  }, [active, randomMode, results, loadDownloadedMap]);

  useEffect(() => {
    const prevRevision = lastSourceRevisionRef.current;
    lastSourceRevisionRef.current = sourceRevision;
    const sourceStillValid = mediaSources.some(item => item.id === source);
    if (prevRevision <= 1 && sourceRevision <= 1 && sourceStillValid) return;
    invalidateList(); closeDetail(); pageCache.clear(); discoveryPages.clear();
    refreshFirstPage.current = false;
    refreshToFirstPage.current = false;
    setGenre(''); setPage(1); setResults([]); setMeta({ total: 0, totalPages: 0, genres: [] });
    setRefreshNotice('');
    if (!sourceStillValid) { setSource('hongguo'); setCategory('real-drama'); }
  }, [sourceRevision, mediaSources, invalidateList, closeDetail, discoveryPages]);

  useEffect(() => {
    if (active && !randomMode && !sourcesLoading && mediaSources.some(item => item.id === source)) {
      const forceRefresh = refreshFirstPage.current;
      refreshFirstPage.current = false;
      loadList(category, genre, page, forceRefresh);
    }
    return invalidateList;
  }, [active, randomMode, category, genre, page, loadList, sourcesLoading, mediaSources, invalidateList]);

  const openRandom = () => {
    if (randomMode) return;
    invalidateList();
    closeDetail();
    setRandomMode(true);
  };

  const exitRandom = () => {
    setRandomMode(false);
  };

  const refreshList = () => {
    if (appCatalog && page > 1) {
      invalidateList();
      refreshFirstPage.current = true;
      refreshToFirstPage.current = true;
      setPage(1);
    } else {
      return loadList(category, genre, page, true);
    }
  };

  const retryList = () => meta.cursorExpired
    ? refreshList()
    : loadList(category, genre, page, !appCatalog);

  const switchCatalogChannel = (next) => {
    if (!['app', 'web'].includes(next) || next === catalogChannel) return;
    setRandomMode(false);
    invalidateList(); closeDetail();
    refreshFirstPage.current = false;
    refreshToFirstPage.current = false;
    setCatalogChannel(next);
    setGenre(''); setPage(1); setCompletion('all');
    setResults([]); setMeta({ total: 0, totalPages: 0, genres: [] });
    setSourceUrl(''); setError(''); setRefreshNotice(''); setUnsupported(false);
    try { localStorage.setItem(CATALOG_CHANNEL_KEY, next); } catch (_) { /* selection still works for this launch */ }
  };

  const switchSource = (next) => {
    if (next === source) return;
    setRandomMode(false);
    invalidateList();
    closeDetail();
    refreshFirstPage.current = false;
    refreshToFirstPage.current = false;
    setSource(next);
    setCategory('real-drama');
    setGenre('');
    setPage(1);
    setResults([]);
    setMeta({ total: 0, totalPages: 0, genres: [] });
    setSourceUrl('');
    setError('');
    setRefreshNotice('');
  };

  const selectDiscoveryBatch = (cat, gen) => {
    const sameQuery = cat === category && gen === genre;
    if (sameQuery && loading) return;
    const previous = discoveryPages.get(JSON.stringify([source, source === 'hongguo' ? catalogChannel : '', cat, gen]))?.meta;
    const hasMore = previous && (previous.totalPages ? previous.page < previous.totalPages : previous.hasMore);
    const next = sameQuery && meta.cursorExpired ? 1 : hasMore ? previous.page + 1 : 1;
    refreshToFirstPage.current = false;
    if (sameQuery && next === page) return loadList(cat, gen, next, next === 1 || !appCatalog);
    invalidateList();
    refreshFirstPage.current = next === 1;
    setError(''); setRefreshNotice('');
    if (cat !== category) {
      setResults([]); setMeta({ total: 0, totalPages: 0, genres: [] });
    }
    setCategory(cat); setGenre(gen); setPage(next);
  };

  const switchCategory = (slug) => {
    if (randomMode) {
      setRandomMode(false);
      if (slug === category) return;
    }
    if (!isRankingCategory(slug) && slug !== 'comic') return selectDiscoveryBatch(slug, '');
    if (slug === category) return;
    invalidateList();
    refreshFirstPage.current = false;
    refreshToFirstPage.current = false;
    setError('');
    setRefreshNotice('');
    setMeta({ total: 0, totalPages: 0, genres: [] });
    setCategory(slug);
    setGenre('');
    setPage(1);
    setResults([]);
  };

  const switchGenre = (slug) => {
    if (!isRankingCategory(category) && category !== 'comic') return selectDiscoveryBatch(category, slug);
    if (slug === genre) return;
    invalidateList();
    refreshToFirstPage.current = false;
    setError('');
    setRefreshNotice('');
    setGenre(slug);
    setPage(1);
    // loadList keeps the previous grid visible until the new genre arrives.
  };

  const gotoPage = (p) => {
    if (meta.cursorExpired) return;
    const max = meta.totalPages || (meta.page || page) + (meta.hasMore ? 1 : 0);
    const next = Math.min(Math.max(1, p), max);
    if (next === page) {
      if (error) loadList(category, genre, next);
      return;
    }
    invalidateList();
    setError('');
    setRefreshNotice('');
    setPage(next);
    listScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    document.querySelector('.main-content:not([hidden])')?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // ===== 打开某部剧 =====
  const openSeries = async (item) => {
    const request = ++detailRequest.current;
    setPendingDetail(item);
    setDetail(null);
    setSelectedIdx(new Set());
    setRangeInput('');
    setRangeError('');
    try {
      const res = await window.electronAPI.searchResolve(item.series_id, { contentType: item.content_type });
      if (request !== detailRequest.current) return;
      if (!res || !res.success) {
        showToast((res && res.error) || '拉取分集失败', 'error');
        return;
      }
      const data = res.data;
      // 合并下载状态
      const epRes = await window.electronAPI.getSeriesEpisodes(item.series_id);
      if (request !== detailRequest.current) return;
      const statusMap = {};
      if (epRes && epRes.success) {
        for (const e of epRes.data.episodes) statusMap[e.vid_index] = e;
      }
      const episodes = data.episodes.map((ep) => ({
        ...ep,
        status: statusMap[ep.vid_index] ? statusMap[ep.vid_index].status : 'missing',
        progress: statusMap[ep.vid_index] ? statusMap[ep.vid_index].progress : 0,
        fileUrl: statusMap[ep.vid_index] ? statusMap[ep.vid_index].fileUrl : null,
      }));
      setDetail(mergeSeriesMetrics(item, {
        ...data,
        description: data.description || data.intro || item?.description || '',
        tags: Array.isArray(data.tags) && data.tags.length ? data.tags : (Array.isArray(item?.tags) ? item.tags : []),
        completion_status: data.completion_status || item?.completion_status || '',
        episodes,
        completedCount: episodes.filter((e) => e.status === 'completed').length,
      }));
      // 默认全选未下载的免费公开集（跳过海外会员付费集 account_locked，防手滑批量抓取封号）
      setSelectedIdx(new Set(episodes.filter((e) => !e.locked && !e.account_locked && e.status !== 'completed').map((e) => e.vid_index)));
      if (/^\d{6,30}$/.test(String(item.series_id)) && typeof window.electronAPI?.getPublicDetails === 'function') {
        const targetId = String(item.series_id);
        window.electronAPI.getPublicDetails(item.series_id).then((pub) => {
          if (request !== detailRequest.current || !pub?.success) return;
          setDetail(prev => (prev && String(prev.series_id) === targetId ? mergeSeriesMetrics(prev, pub) : prev));
          const patchList = (list) => {
            let changed = false;
            const next = list.map((row) => {
              if (String(row?.series_id) !== targetId) return row;
              const updated = patchCardPublicMetrics(row, pub);
              if (updated !== row) changed = true;
              return updated;
            });
            return changed ? next : list;
          };
          setResults(prev => patchList(prev));
          for (const [cacheKey, entry] of pageCache.entries()) {
            if (!Array.isArray(entry?.results)) continue;
            const patched = patchList(entry.results);
            if (patched !== entry.results) pageCache.set(cacheKey, { ...entry, results: patched });
          }
          for (const [queryKey, entry] of discoveryPages.entries()) {
            if (!Array.isArray(entry?.results)) continue;
            const patched = patchList(entry.results);
            if (patched !== entry.results) discoveryPages.set(queryKey, { ...entry, results: patched });
          }
        }).catch(() => {});
      }
    } catch (e) {
      if (request === detailRequest.current) showToast('打开失败: ' + e.message, 'error');
    } finally {
      if (request === detailRequest.current) setPendingDetail(null);
    }
  };

  const toggleIdx = (idx) => {
    if (!detail?.episodes.some((ep) => ep.vid_index === idx && !ep.locked)) return;
    const next = new Set(selectedIdx);
    if (next.has(idx)) next.delete(idx);
    else next.add(idx);
    setSelectedIdx(next);
  };

  // 区间快选：用户手填区间保留精确范围；快捷按钮（前10/前30/后30）默认跳过海外付费集
  const applyRange = (expr, skipAccountLocked = false) => {
    if (!detail) return;
    try {
      const nums = parseEpisodeRange(expr, detail.episodes.length);
      setSelectedIdx(new Set(detail.episodes.filter((e) => !e.locked && (!skipAccountLocked || !e.account_locked) && nums.has(e.vid_index)).map((e) => e.vid_index)));
      setRangeError('');
    } catch (error) { setRangeError(error.message); }
  };

  const downloadSelected = async () => {
    if (!detail || selectedIdx.size === 0) return;
    const request = detailRequest.current;
    setSubmitting(true);
    try {
      const eps = detail.episodes.filter((e) => !e.locked && selectedIdx.has(e.vid_index));
      const res = await window.electronAPI.hongguoDownloadBatch({
        seriesId: detail.series_id,
        seriesTitle: detail.series_title,
        episodes: eps,
      });
      if (res && res.success) {
        showToast(`已加入下载队列：${res.count} 集`);
        // A stale success must not close a newer drawer or force navigation after the
        // user closed the detail, opened another series, or left the page.
        if (request === detailRequest.current) {
          setDetail(null);
          if (onNavigate) onNavigate('manager');
        }
      } else {
        showToast((res && res.error) || '提交下载失败', 'error');
      }
    } catch (e) {
      showToast('提交异常: ' + e.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // 从第一集开始；播放器按实际状态选择本地或在线片源。
  const playNow = async (vidIndex) => {
    if (!detail) return;
    const first = detail.episodes.find((e) => !e.locked && (typeof vidIndex !== 'number' || e.vid_index === vidIndex));
    if (!first) return;
    try {
      const res = await window.electronAPI.playSeries({ seriesId: detail.series_id, vidIndex: first.vid_index });
      if (res?.success) closeDetail();
      else showToast(res?.error || '打开播放器失败，请重试', 'error');
    } catch (e) {
      showToast('打开播放器失败: ' + e.message, 'error');
    }
  };

  useDialogKeyboard(active && !!(detail || pendingDetail), closeDetail, '.browse-drawer');

  const visibleResults = completion === 'all' ? results : results.filter((item) => item.completion_status === completion);
  // Keep the label and navigation anchored to the cards that actually loaded.
  const displayedPage = meta.page || page;
  const totalPages = meta.totalPages || 0;
  const hasNextBatch = results.length > 0 && (totalPages ? displayedPage < totalPages : meta.hasMore);
  const pageNumbers = useMemo(() => {
    if (!totalPages) return [];
    const out = [];
    const cur = displayedPage;
    const push = (n) => {
      if (n >= 1 && n <= totalPages && !out.includes(n)) out.push(n);
    };
    out.push(1);
    for (let i = cur - 1; i <= cur + 1; i++) push(i);
    push(totalPages);
    return out.sort((a, b) => a - b);
  }, [totalPages, displayedPage]);

  useEffect(() => {
    if (!active || browseMode !== 'catalog' || randomMode || typeof window === 'undefined') return undefined;
    const node = gridRef.current;
    if (!node) return undefined;
    const measure = () => {
      const width = node.clientWidth || node.getBoundingClientRect?.().width || 0;
      const gap = width && window.innerWidth <= 960 ? 16 : 20;
      const scale = posterScaleForSize(document.documentElement?.getAttribute?.('data-poster-size'));
      setNaturalCols(computeNaturalBrowseColumns(width, window.innerWidth, scale, gap));
    };
    measure();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(node);
    const mo = typeof MutationObserver === 'function' && document.documentElement
      ? new MutationObserver(measure)
      : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-poster-size'] });
    window.addEventListener?.('resize', measure);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener?.('resize', measure);
    };
  }, [active, browseMode, randomMode, loading, visibleResults.length]);

  const balancedCols = chooseBalancedBrowseColumns(naturalCols, visibleResults.length);

  const completionControl = <div className="browse-completion-filter">
    <label htmlFor="browse-completion">{t("剧集状态")}</label>
    <select id="browse-completion" className="input-field" value={completion}
      onChange={event => setCompletion(event.target.value)}>
      <option value="all">{t("全部")}</option>
      <option value="completed">{t("已完结")}</option>
      <option value="ongoing">{t("更新中")}</option>
    </select>
  </div>;

  const modeTabs = (
    <div className="browse-mode-tabs" role="group" aria-label={t("发现与搜索")}>
      <button type="button" className={`browse-mode-tab ${browseMode === 'catalog' ? 'active' : ''}`}
        aria-pressed={browseMode === 'catalog'} onClick={() => setBrowseMode('catalog')}>
        <Film size={14} /><span>{t("片单")}</span>
      </button>
      <button type="button" className={`browse-mode-tab ${browseMode === 'new-dramas' ? 'active' : ''}`}
        aria-pressed={browseMode === 'new-dramas'} onClick={() => setBrowseMode('new-dramas')}>
        <Calendar size={14} /><span>{t("新剧查询")}</span>
      </button>
      <button type="button" className={`browse-mode-tab ${browseMode === 'search' ? 'active' : ''}`}
        aria-pressed={browseMode === 'search'} onClick={() => openSearch('search')}>
        <Search size={14} /><span>{t("搜索剧集")}</span>
      </button>
      <button type="button" className={`browse-mode-tab ${browseMode === 'input' ? 'active' : ''}`}
        aria-pressed={browseMode === 'input'} onClick={() => openSearch('input')}>
        <Link2 size={14} /><span>{t("粘贴链接 / ID")}</span>
      </button>
    </div>
  );

  return (
    <div className="browse-container">
      {browseMode !== 'new-dramas' && (
        <div className="browse-top-deck">
          <div className="browse-header">
            {modeTabs}
            {browseMode === 'catalog' && <div className="browse-header-right">
              {!randomMode && mediaSources.length > 1 && <label className="source-control">{t("来源")}<select className="input-field" aria-label={t("短剧来源")} value={source} onChange={(e) => switchSource(e.target.value)}>{mediaSources.map(({ id, label }) => <option key={id} value={id}>{id.startsWith('custom:') ? label : t(label)}</option>)}</select></label>}
              {!randomMode && source === 'hongguo' && <label className="source-control">{t('目录线路')}<select className="input-field" aria-label={t("红果目录线路")} value={catalogChannel} onChange={(e) => switchCatalogChannel(e.target.value)}><option value="app">{t('App（快速 · 部分片单）')}</option><option value="web">{t('官网（完整目录）')}</option></select></label>}
              {!randomMode && <button className="btn btn-outline" disabled={loading || sourcesLoading || meta.cursorExpired || page !== displayedPage || !hasNextBatch} onClick={() => gotoPage(displayedPage + 1)}><RefreshCw size={15} />{t("换一批")}</button>}
              <button className="btn btn-outline" aria-label={t("刷新片单")} disabled={!randomMode && (loading || sourcesLoading)} onClick={() => randomMode ? setRandomRefresh(value => value + 1) : refreshList()}><RefreshCw size={15} />{t('刷新片单')}</button>
              {!randomMode && meta.total > 0 && <span className="browse-stat">{t("共 ")}{t(meta.total)}{t(" 部")}</span>}
            </div>}
          </div>

          {browseMode === 'catalog' && <ContinueWatching active={active} />}
        </div>
      )}
      {browseMode === 'new-dramas' ? (
        <NewDramas
          active={active && browseMode === 'new-dramas'}
          embedded
          topTabs={modeTabs}
          onNavigate={onNavigate}
          accountLibrary={accountLibrary}
        />
      ) : browseMode !== 'catalog' ? (
        <div className="browse-list-area">
          <HongguoDownload
            active={active && browseMode !== 'catalog'}
            embedded
            initialTab={browseMode}
            tabRequest={searchTabRequest}
            onTabChange={next => setBrowseMode(next)}
            onNavigate={onNavigate}
            accountLibrary={accountLibrary}
          />
        </div>
      ) : <>
      {!randomMode && refreshNotice && <p className="browse-source-note" role="status">{t(refreshNotice)}</p>}

      {/* 分类 tab 与摇一摇 */}
      <div className="browse-category-shelf">
        {source === 'hongguo' ? <>
          {[false, true].map(ranking => {
            const group = (categories.length ? categories : [{ slug: 'real-drama', label: '真人剧' }])
              .filter(c => (c.group === 'rank' || isRankingCategory(c.slug)) === ranking);
            return group.length > 0 && <div className="browse-cats" role="group" aria-label={t(ranking ? '热播榜单' : '短剧分类')} key={String(ranking)}>
              {group.map((c) => (
                <button
                  key={c.slug}
                  className={`browse-cat ${!randomMode && category === c.slug ? 'active' : ''}`}
                  aria-pressed={!randomMode && category === c.slug}
                  onClick={() => switchCategory(c.slug)}
                >
                  {t(c.label)}
                </button>
              ))}
            </div>;
          })}
          <div className="browse-cats" role="group" aria-label={t("随机发现")}>
            <button className={`browse-cat drama-random-tab ${randomMode ? 'active' : ''}`} aria-pressed={randomMode} onClick={openRandom}>{t("摇一摇")}</button>
          </div>
        </> : (
          <div className="browse-cats" role="group" aria-label={t("短剧分类")}>
            <button className={`browse-cat ${!randomMode ? 'active' : ''}`} aria-pressed={!randomMode} onClick={exitRandom}>{t("来源片单")}</button>
            <button className={`browse-cat drama-random-tab ${randomMode ? 'active' : ''}`} aria-pressed={randomMode} onClick={openRandom}>{t("摇一摇")}</button>
          </div>
        )}
        {!randomMode && completionControl}
      </div>

      {randomMode ? (
        <div className="browse-list-area">
          <RandomDrama active={active && randomMode} refreshKey={randomRefresh} onNavigate={onNavigate} />
        </div>
      ) : <>
      {sourcesError && <p className="browse-source-note" role="status">{t("来源列表更新失败，暂用上次列表。可在设置重新保存来源后重试。")}</p>}
      {source.startsWith('custom:') && <p className="browse-source-note">{t("来自 ")}{t(mediaSourceLabel(source, mediaSources))}{t(" 的接口目录，按来源顺序显示，不代表热播榜。")}</p>}
      {source === 'xifan' && <p className="browse-source-note">{t("当前提供题材分类，西饭热播榜暂未接入。")}</p>}
      {source === 'reelshort' && <p className="browse-source-note">{t("官网公开片单，按原顺序显示，每类最多 12 部；当前只提供首页快照，无后续分页。如需按个人会员权限观看，可在「设置 → 来源与网络」登录官网账号（请勿批量抓取或拼命下载，极易封号）。")}</p>}
      {source === 'dramabox' && <p className="browse-source-note">{t("DramaBox 官网公开片单；如需按个人会员权限观看，可在「设置 → 来源与网络」登录官网账号（请勿批量抓取或拼命下载，极易封号）。")}</p>}

      {/* 题材 chips */}
      <div className="browse-filters">
      {meta.genres.length > 0 && (
        <div className="browse-genres">
          <button
            className={`genre-chip ${genre === '' ? 'active' : ''}`}
            onClick={() => switchGenre('')}
          >
            {t(source === 'xifan' ? '默认分类' : '全部')}
          </button>
          {meta.genres.map((g) => (
            <button
              key={g.slug}
              className={`genre-chip ${genre === g.slug ? 'active' : ''}`}
              onClick={() => switchGenre(g.slug)}
            >
              {t(g.label)}
            </button>
          ))}
        </div>
      )}
      </div>

      {error && results.length > 0 && <div className="alert alert-error browse-update-error" role="alert">
        <span>{t(error)}</span><button className="btn btn-outline btn-sm" disabled={loading || sourcesLoading} onClick={retryList}>{t("重试")}</button>
      </div>}

      {loading && results.length > 0 && <div className="browse-loading" role="status"><RefreshCw size={18} className="spin" /><span>{t("正在更新片单，仍可浏览上次结果…")}</span><button className="btn btn-outline btn-sm" onClick={cancelList}>{t("取消加载")}</button></div>}

      <div className="browse-list-area" ref={listScrollRef}>
        {!loading && !error && results.length > 0 && visibleResults.length === 0 && <div className="browse-filter-empty" role="status"><p>{t("本页没有明确标记为")}{t(completion === 'completed' ? '已完结' : '更新中')}{t("的剧集。")}</p><button className="btn btn-outline" onClick={() => setCompletion('all')}>{t("显示本页全部")}</button></div>}

        {error && results.length === 0 && <div className="browse-error-state" role={unsupported ? 'status' : 'alert'}><Film size={36} /><h3>{t(unsupported ? '这里是图文漫画' : '暂时没能加载剧集')}</h3><p>{t(error)}</p><div className="search-empty-actions">{unsupported ? <button className="btn btn-primary" onClick={() => switchCategory('comic-drama')}>{t("查看漫剧")}</button> : <button className="btn btn-primary" onClick={retryList}><RefreshCw size={15} />{t("重新加载")}</button>}<button className="btn btn-outline" onClick={() => openSearch('search')}>{t("按剧名搜索")}</button></div></div>}

        {loading && results.length === 0 ? (
          <div className="browse-loading-state" role="status"><div className="browse-loading"><RefreshCw size={18} className="spin" /><span>{t("正在加载")}{t(categories.find((item) => item.slug === category)?.label || '短剧')}…</span><button className="btn btn-outline btn-sm" onClick={cancelList}>{t("取消加载")}</button></div><div className="poster-skeletons" aria-hidden="true">{Array.from({ length: 5 }, (_, i) => <div className="poster-skeleton" key={i}><div /><span /><span /></div>)}</div></div>
        ) : (
          <>
            {skin === 'soft' && visibleResults.length > 1 && (
              <SoftCardStack
                compact
                items={visibleResults}
                activeIndex={Math.min(stackIndex, visibleResults.length - 1)}
                onSelectIndex={setStackIndex}
                onExpandItem={item => openSeries(item)}
                ranking={isRankingCategory(category)}
                sourceLabel={t(mediaSourceLabel(source, mediaSources))}
              />
            )}
            <div
              className="browse-grid"
              ref={gridRef}
              style={balancedCols ? { gridTemplateColumns: `repeat(${balancedCols}, minmax(0, 1fr))` } : undefined}
            >
            {visibleResults.map((item) => {
              const dl = downloadedMap[String(item.series_id)];
              const heatText = formatHeatText(item);
              const playText = formatPlayCountText(item.play_count);
              const ratingText = formatRatingText(item.rating);
              const favText = formatFavoriteText(item.favorite_count);
              const coverMetric = heatText || playText;
              const showPlayInMeta = Boolean(playText && heatText);
              return (
                <div className="browse-card-item" key={item.series_id}>
                <button
                  type="button"
                  className="browse-card"
                  onClick={() => openSeries(item)}
                  title={tc(item.series_title)}
                >
                  <div className="browse-cover">
                    {item.rank > 0 && <span className="browse-rank-badge">{t("榜单第 {0} 名", [item.rank])}</span>}
                    {item.cover ? (
                      <img src={item.cover} alt={tc(item.series_title)} loading="lazy" decoding="async" />
                    ) : (
                      <div className="cover-placeholder"><Film size={22} /></div>
                    )}
                    {coverMetric && (
                      <span className="browse-cover-metric">{heatText ? `🔥 ${translateMetric(coverMetric)}` : translateMetric(coverMetric)}</span>
                    )}
                    {(item.episode_label || item.episode_count > 0) && (
                      <span className="browse-ep-badge">{t(item.episode_label || formatEpisodeText(item))}</span>
                    )}
                    {dl && dl.completed > 0 && (
                      <span className="browse-dl-badge">
                        <Check size={11} /> {t(dl.completed)}/{t(dl.total)}
                      </span>
                    )}
                    <div className="browse-hover">
                      <span className="browse-hover-play">
                        <Play size={16} /> {t(dl && dl.completed > 0 ? '播放' : '查看')}
                      </span>
                    </div>
                  </div>
                  <div className="browse-card-title">{tc(item.series_title)}</div>
                  {item.completion_status === 'completed' && <div className="browse-completion-label">{t("已完结")}</div>}
                  {item.completion_status === 'ongoing' && <div className="browse-completion-label">{t("更新中")}</div>}
                  {(ratingText || favText || showPlayInMeta) && (
                    <div className="browse-card-metrics">
                      {ratingText && <span className="browse-metric-rating" title={t("评分")}>★ {translateMetric(ratingText)}</span>}
                      {favText && <span className="browse-metric-item" title={t("收藏")}>{translateMetric(favText)}</span>}
                      {showPlayInMeta && <span className="browse-metric-item" title={t("播放")}>{translateMetric(playText)}</span>}
                    </div>
                  )}
                  {item.tags && item.tags.length > 0 && (
                    <div className="browse-card-tags">
                      {item.tags.slice(0, 2).map((tag) => (
                        <span key={tag} className="browse-tag">{translateMetric(tag)}</span>
                      ))}
                    </div>
                  )}
                </button>
                </div>
              );
            })}
            </div>
          </>
        )}
      </div>

      {/* 分页 */}
      {totalPages > 1 && (
        <div className="browse-pager" role="group" aria-label={t("翻页")}>
          <button className="pager-item" aria-label={t("上一页")} disabled={displayedPage <= 1 || meta.cursorExpired} onClick={() => gotoPage(displayedPage - 1)}>‹</button>
          {pageNumbers.map((n, i) => (
            <React.Fragment key={n}>
              {i > 0 && n - pageNumbers[i - 1] > 1 && <span className="pager-gap">…</span>}
              <button
                className={`pager-item ${n === displayedPage ? 'active' : ''}`}
                disabled={meta.cursorExpired}
                onClick={() => gotoPage(n)}
              >
                {t(n)}
              </button>
            </React.Fragment>
          ))}
          <button className="pager-item" aria-label={t("下一页")} disabled={displayedPage >= totalPages || meta.cursorExpired} onClick={() => gotoPage(displayedPage + 1)}>›</button>
        </div>
      )}

      {!totalPages && (displayedPage > 1 || meta.hasMore) && <div className="browse-pager" role="group" aria-label={t("翻页")}><button className="pager-item" disabled={displayedPage <= 1 || loading || meta.cursorExpired} onClick={() => gotoPage(displayedPage - 1)}>{t("上一页")}</button><span className="pager-status" aria-live="polite">{t("第 {0} 页", [displayedPage])}</span><button className="pager-item" disabled={!meta.hasMore || loading || meta.cursorExpired} onClick={() => gotoPage(displayedPage + 1)}>{t("下一页")}</button></div>}
      </>}
      </>}

      {/* ===== 剧集详情抽屉 ===== */}
      {(detail || pendingDetail) && (
        <div className={`browse-drawer-mask${detail ? '' : ' browse-loading-mask'}`} onClick={closeDetail}>
          <div className={`browse-drawer${detail ? '' : ' browse-drawer-loading'}`} role="dialog" aria-modal="true"
            aria-labelledby="browse-drawer-label" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="browse-drawer-head">
              {detail ? (
                <div className="browse-drawer-title" id="browse-drawer-label">
                  <Film size={18} />
                  <span>{`《${tc(detail.series_title)}》`}</span>
                </div>
              ) : <>
                <div className="browse-loading-cover" aria-hidden="true">
                  {pendingDetail.cover ? <img src={pendingDetail.cover} alt="" /> : <Film size={20} />}
                </div>
                <div className="browse-loading-copy">
                  <strong id="browse-drawer-label">{tc(pendingDetail.series_title) || t("剧集详情")}</strong>
                  <p role="status"><RefreshCw size={14} className="spin" aria-hidden="true" />{t("正在加载分集…")}</p>
                </div>
              </>}
              <button className="icon-btn" onClick={closeDetail} aria-label={t("关闭")} title={t("关闭")}>
                <X size={16} />
              </button>
            </div>

            {detail && (
              <>
                <div className="browse-drawer-body">
                  <div className="browse-drawer-info">
                    {detail.cover && <img key={detail.cover} src={detail.cover} alt="" className="browse-drawer-cover" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.display = 'none'; }} />}
                    <div className="browse-drawer-meta">
                      <div className="browse-drawer-count">
                        {t(mediaSourceLabel(detail.series_id, mediaSources))}{t(" · 共 ")}{t(detail.total)}{t(" 集 · 已下载 ")}<b>{t(detail.completedCount)}</b>{t(" 集")}
                        {detail.completion_status === 'completed' && <span className="browse-drawer-status">{t("已完结")}</span>}
                        {detail.completion_status === 'ongoing' && <span className="browse-drawer-status">{t("更新中")}</span>}
                      </div>
                      {(formatRatingText(detail.rating) || formatHeatText(detail) || formatFavoriteText(detail.favorite_count) || formatPlayCountText(detail.play_count)) && (
                        <div className="series-metrics-bar">
                          {formatRatingText(detail.rating) && (
                            <span className="series-metric-rating">
                              <strong>★ {translateMetric(formatRatingText(detail.rating))}</strong>
                              {formatRatingCountText(detail.rating_count) && <small>{translateMetric(formatRatingCountText(detail.rating_count))}</small>}
                            </span>
                          )}
                          {formatHeatText(detail) && <span className="series-metric-item series-metric-heat">🔥 {translateMetric(formatHeatText(detail))}</span>}
                          {formatFavoriteText(detail.favorite_count) && <span className="series-metric-item">{translateMetric(formatFavoriteText(detail.favorite_count))}</span>}
                          {formatPlayCountText(detail.play_count) && <span className="series-metric-item">{translateMetric(formatPlayCountText(detail.play_count))}</span>}
                        </div>
                      )}
                      <SeriesQuickActions
                        seriesId={detail.series_id}
                        title={detail.series_title}
                        cover={detail.cover}
                        upcoming={detail.upcoming === true || detail.total === 0 || !detail.episodes?.length}
                        showLocalFavorite
                        showAccountFollow
                        showAccountReserve={detail.upcoming === true || detail.total === 0 || !detail.episodes?.length}
                        accountLibrary={accountLibrary}
                        className="browse-drawer-quick-actions"
                        onFeedback={(text, type) => showToast(text, type)}
                      />
                      {detail.tags && detail.tags.length > 0 && (
                        <div className="browse-drawer-tags">
                          {detail.tags.slice(0, 4).map((tag) => (
                            <span key={tag} className="browse-drawer-tag">{translateMetric(tag)}</span>
                          ))}
                        </div>
                      )}
                      {detail.description && <p className="browse-drawer-desc" title={tc(detail.description)}>{tc(detail.description)}</p>}
                      {detail.web_accessible_episodes != null && detail.web_accessible_episodes < detail.total && (
                        <div className="browse-drawer-sub">{t("网页源提供前 ")}{t(detail.web_accessible_episodes)}{t(" 集，后续集数自动尝试 App 片源。")}</div>
                      )}
                      {detail.episodes.some((ep) => ep.locked) && <div className="browse-drawer-sub">{t("标记“锁定”的集数需在来源平台解锁，本应用不提供解锁。")}</div>}
                      {/^(reelshort|dramabox):/.test(String(detail.series_id || '')) && (
                        <div className="browse-drawer-sub builtin-source-risk-inline" role="note">{t("风险提示：如已登录个人会员账号，请仅按正常观看需求使用，切勿拼命下载或批量抓取付费视频，高频请求极易触发平台风控导致封号，请勿滥用。")}</div>
                      )}
                    </div>
                    <div className="browse-drawer-hero-actions">
                      <button className="btn btn-primary browse-play-primary" disabled={!detail.episodes.some((ep) => !ep.locked)} onClick={playNow}>
                        <Play size={16} />
                        {t('立即播放')}
                      </button>
                    </div>
                  </div>

                  <div className="browse-eps">
                    {detail.episodes.map((ep) => (
                      <button
                        disabled={ep.locked === true}
                        aria-pressed={selectedIdx.has(ep.vid_index)}
                        key={ep.vid_index}
                        className={`ep-chip ep-${ep.status} ${selectedIdx.has(ep.vid_index) ? 'ep-picked' : ''}`}
                        onClick={() => toggleIdx(ep.vid_index)}
                        title={(ep.locked ? t('需在来源平台解锁') : tc(ep.title) || t(`第 ${ep.vid_index} 集`))}
                      >
                        <span className="ep-num">{t(ep.vid_index)}</span>{ep.locked && <span className="ep-lock-label">{t("锁定")}</span>}
                        {ep.status === 'completed' && <Check size={11} className="ep-badge" />}
                        {selectedIdx.has(ep.vid_index) && <span className="ep-pick-dot" />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="browse-drawer-foot">
                  <div className="browse-dl-tools">
                    <div className="preset-row">
                      <button className="btn-chip" onClick={() => applyRange(`1-${Math.min(10, detail.total)}`, true)}>{t("前10集")}</button>
                      <button className="btn-chip" onClick={() => applyRange(`1-${Math.min(30, detail.total)}`, true)}>{t("前30集")}</button>
                      <button className="btn-chip" onClick={() => applyRange(`${Math.max(1, detail.total - 29)}-${detail.total}`, true)}>{t("后30集")}</button>
                      <button className="btn-chip" onClick={() => setSelectedIdx(new Set(detail.episodes.filter((e) => !e.locked && !e.account_locked).map((e) => e.vid_index)))}>{t("全选")}</button>
                      <button className="btn-chip" onClick={() => setSelectedIdx(new Set())}>{t("清空")}</button>
                    </div>
                    <div className="browse-range-row">
                      <input
                        type="text"
                        className="input-field"
                        aria-label={t("选择集数范围")}
                        placeholder={t("区间，如 1-50 或 1,3,5")}
                        value={rangeInput}
                        onChange={(e) => { setRangeInput(e.target.value); setRangeError(''); }}
                        onKeyDown={(e) => isSubmitKey(e) && applyRange(rangeInput)}
                      />
                      <button className="btn btn-outline btn-sm" onClick={() => applyRange(rangeInput)}>{t("应用")}</button>
                    </div>
                  </div>
                  {rangeError && <p className="alert alert-error browse-range-error" role="alert">{t(rangeError)}</p>}
                  <div className="browse-dl-action-row">
                    <div className="browse-drawer-sub browse-dl-count">{t("选中 ")}<RollingNumber value={selectedIdx.size} />{t(" 集待下载")}</div>
                    <div className="browse-foot-right">
                      <button
                        className="btn btn-outline"
                        disabled={submitting || selectedIdx.size === 0}
                        onClick={downloadSelected}
                      >
                        <Download size={15} />
                        {t(`下载选中 (${selectedIdx.size})`)}
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {toast && (
        <div className={`dm-toast dm-toast-${toast.type}`} onClick={() => setToast(null)}>
          {toast.text}
        </div>
      )}
    </div>
  );
}

export default Browse;
