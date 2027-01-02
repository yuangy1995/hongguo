import * as i18n from '../i18n';
import React, { useState, useRef, useEffect } from 'react';
import './HongguoDownload.css';
import { Search, Film, RefreshCw, ExternalLink } from './icons';
import { isSubmitKey } from './episodeRange';
import { readSearchHistory, saveSearchTerm, removeSearchTerm, clearSearchHistory, rememberCatalogTitles, getSearchSuggestions } from '../searchHistory';

import useMediaSources from './useMediaSources';
import { mediaSourceLabel } from './mediaSourcesModel.mjs';
import { rankSearchResults, formatSearchRating, formatSearchHeat } from './searchRanking.mjs';
import { formatFavoriteText, formatPlayCountText, formatEpisodeText } from './seriesMetrics.mjs';

const { getLanguage, t, useLanguage } = i18n;
const tc = value => (typeof i18n.tc === 'function' ? i18n.tc(value) : value);
const fmtMetric = value => (typeof i18n.translateMetric === 'function' ? i18n.translateMetric(value) : localizedMetric(value));

const SEARCH_SAFETY_TIMEOUT_MS = 25000;

function localizedMetric(text) {
  const match = /^([\d.,]+)\s*([万亿]?)\s*(分|热度|在看|播放|人看|赞|收藏)$/.exec(text);
  if (!match) return text;
  const [, number, unit, label] = match;
  let amount = unit ? t(`{0}${unit}`, [number]) : number;
  if (getLanguage() === 'en' && unit) {
    const value = Number(number.replace(/,/g, '')) * (unit === '亿' ? 1e8 : 1e4);
    if (Number.isFinite(value)) amount = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  }
  return t(`{0}${label}`, [amount]);
}

/**
 * SearchPanel —— 按所选来源搜索短剧
 * 拿到 series_id 后交给父组件走既有的「拉全集 + 选集下载」流程。
 */
function SearchPanel({ onSelectSeries, onViewSeries, onSwitchToInput, active = true }) {
  useLanguage();
  const [source, setSource] = useState('all');
  const { sources: mediaSources, revision: sourceRevision, loading: sourcesLoading, error: sourcesError } = useMediaSources();
  const requestVersion = useRef(0);
  const pendingSearch = useRef(null);
  const progressiveSearchRef = useRef(null);
  const suggestVersion = useRef(0);
  const suggestTimer = useRef(null);
  const [onlineSuggestions, setOnlineSuggestions] = useState([]);
  useEffect(() => () => {
    requestVersion.current++;
    metricsVersion.current++;
    progressiveSearchRef.current = null;
    suggestVersion.current++;
    clearTimeout(suggestTimer.current);
    cancelMore();
  }, []);
  useEffect(() => {
    if (!active) return undefined;
    window.electronAPI?.prewarmNewDramas?.().catch?.(() => {});
    return undefined;
  }, [active]);
  useEffect(() => {
    if (!window.electronAPI?.onSearchSeriesUpdate) return undefined;
    const off = window.electronAPI.onSearchSeriesUpdate((payload) => {
      const ctx = progressiveSearchRef.current;
      if (!ctx || !payload?.success || payload.requestId !== ctx.request || ctx.request !== requestVersion.current) return;
      const idx = ctx.sources.indexOf(payload.source || 'hongguo');
      if (idx < 0 || ctx.settled[idx]) return;
      ctx.preliminary[idx] = { status: 'fulfilled', value: payload };
      ctx.publishPartial();
    });
    return () => { off?.(); };
  }, []);
  const [keyword, setKeyword] = useState('');
  const [history, setHistory] = useState(readSearchHistory);
  const [historyError, setHistoryError] = useState('');
  const inputRef = useRef(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    // Chromium's native datalist can stay at its old screen position after a container scroll.
    const dismissSuggestions = () => {
      if (!activeRef.current) return;
      if (typeof document === 'undefined' || !document.activeElement || document.activeElement === inputRef.current) {
        inputRef.current?.blur();
      }
    };
    window.addEventListener('scroll', dismissSuggestions, true);
    window.addEventListener('resize', dismissSuggestions);
    return () => {
      window.removeEventListener('scroll', dismissSuggestions, true);
      window.removeEventListener('resize', dismissSuggestions);
    };
  }, []);
  const localSuggestions = getSearchSuggestions(keyword, history);
  const seenSuggestionTerms = new Set(localSuggestions.map(item => item.term.toLowerCase()));
  const suggestions = [
    ...localSuggestions,
    ...onlineSuggestions
      .filter(term => term && !seenSuggestionTerms.has(term.toLowerCase()))
      .map(term => ({ term, source: t('在线联想') })),
  ].slice(0, 12);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState(null); // null=未搜索, []=无结果
  const [error, setError] = useState('');
  const [searchWarning, setSearchWarning] = useState('');
  const [pageTitle, setPageTitle] = useState('');
  const [searchedKeyword, setSearchedKeyword] = useState('');
  const [more, setMore] = useState({});
  const [moreLoading, setMoreLoading] = useState(false);
  const [moreError, setMoreError] = useState('');
  const moreRequest = useRef(null);
  const [pickingId, setPickingId] = useState('');
  const [metricsById, setMetricsById] = useState({});
  const metricsVersion = useRef(0);
  const metricsAttempted = useRef(new Set());
  const cancelMore = () => {
    clearTimeout(moreRequest.current?.timer);
    moreRequest.current = null;
  };

  useEffect(() => {
    if (!active) {
      requestVersion.current++;
      metricsVersion.current++;
      suggestVersion.current++;
      clearTimeout(suggestTimer.current);
      setOnlineSuggestions([]);
      pendingSearch.current = null;
      progressiveSearchRef.current = null;
      setPickingId('');
      setLoading(false);
      cancelMore(); setMoreLoading(false); setMoreError('');
    }
  }, [active]);

  useEffect(() => {
    if (!active || loading || !results?.length || typeof window.electronAPI?.getPublicDetails !== 'function') return undefined;
    const matchedHongguo = results.filter(item => item.source === 'hongguo'
      && /^\d{6,30}$/.test(String(item.series_id || ''))
      && item.relevance <= 1);
    // 仅当存在多部同名/同关键词短剧需要区分时，才对缺失评分/热度的条目后台补拉公开指标，避免单结果场景发多余请求。
    if (matchedHongguo.length < 2) return undefined;
    const targets = matchedHongguo
      .filter(item => !formatSearchRating(item.rating)
        && !formatSearchHeat(item)
        && !metricsAttempted.current.has(String(item.series_id)))
      .slice(0, 8);
    if (!targets.length) return undefined;
    const version = ++metricsVersion.current;
    let cursor = 0;
    const worker = async () => {
      while (cursor < targets.length && version === metricsVersion.current) {
        const item = targets[cursor++];
        const id = String(item.series_id);
        if (metricsAttempted.current.has(id)) continue;
        try {
          const data = await window.electronAPI.getPublicDetails(id);
          if (version !== metricsVersion.current) return;
          metricsAttempted.current.add(id);
          if (!data?.success || (data.series_id && String(data.series_id) !== id)) continue;
          const patch = {};
          if (formatSearchRating(data.rating)) patch.rating = data.rating;
          if (Number.isFinite(Number(data.rating_count)) && Number(data.rating_count) > 0) patch.rating_count = Number(data.rating_count);
          if (typeof data.heat === 'string' && data.heat.trim()) patch.heat = data.heat.trim();
          if (Number.isFinite(Number(data.like_count)) && Number(data.like_count) > 0) patch.like_count = Number(data.like_count);
          if (Number.isFinite(Number(data.favorite_count)) && Number(data.favorite_count) > 0) patch.favorite_count = Number(data.favorite_count);
          if (Number.isFinite(Number(data.play_count)) && Number(data.play_count) > 0) patch.play_count = Number(data.play_count);
          if (Number.isFinite(Number(data.episode_count)) && Number(data.episode_count) > 0) patch.episode_count = Number(data.episode_count);
          if (Object.keys(patch).length) {
            setMetricsById(prev => ({ ...prev, [id]: patch }));
          }
        } catch {}
      }
    };
    const concurrency = Math.min(2, targets.length);
    for (let i = 0; i < concurrency; i++) void worker();
    return () => { metricsVersion.current++; };
  }, [active, loading, results]);

  useEffect(() => {
    requestVersion.current++; pendingSearch.current = null;
    setLoading(false); setPickingId(''); setResults(null); setError(''); setSearchWarning(''); setPageTitle(''); setMore({}); setMoreError(''); setMoreLoading(false); cancelMore();
    if (source !== 'all' && !mediaSources.some(item => item.id === source)) setSource('all');
  }, [sourceRevision, mediaSources]);

  const switchSource = (next) => {
    if (next === source) return;
    requestVersion.current++;
    pendingSearch.current = null;
    setSource(next);
    setLoading(false);
    setPickingId('');
    setResults(null);
    setError('');
    setSearchWarning('');
    setPageTitle('');
    setMore({}); setMoreError(''); setMoreLoading(false); cancelMore();
  };

  useEffect(() => {
    clearTimeout(suggestTimer.current);
    const trimmed = keyword.trim();
    if (!active || !trimmed || /https?:\/\//i.test(trimmed) || !window.electronAPI?.searchSuggest) {
      setOnlineSuggestions([]);
      return undefined;
    }
    const version = ++suggestVersion.current;
    suggestTimer.current = setTimeout(() => {
      window.electronAPI.searchSuggest(trimmed)
        .then(res => {
          if (version !== suggestVersion.current) return;
          const items = Array.isArray(res?.items) ? res.items.map(item => String(item || '').trim()).filter(Boolean) : [];
          setOnlineSuggestions(items);
        })
        .catch(() => {
          if (version === suggestVersion.current) setOnlineSuggestions([]);
        });
    }, 250);
    return () => { clearTimeout(suggestTimer.current); };
  }, [active, keyword]);

  const changeKeyword = (value) => {
    requestVersion.current++;
    pendingSearch.current = null;
    setKeyword(value);
    setLoading(false);
    setPickingId('');
    setResults(null);
    setError('');
    setSearchWarning('');
    setMore({}); setMoreError(''); setMoreLoading(false); cancelMore();
  };

  const clearHistory = () => {
    try {
      clearSearchHistory();
      setHistory([]);
      setHistoryError('');
    } catch {
      setHistoryError('搜索历史清除失败，请重试。');
    }
  };

  const removeHistory = (term) => {
    try {
      setHistory(removeSearchTerm(term));
      setHistoryError('');
    } catch {
      setHistoryError('这条搜索历史删除失败，请重试。');
    }
  };

  const doSearch = async () => {
    if (sourcesLoading) return;
    const kw = keyword.trim();
    if (!kw) {
      setError('请输入剧名关键词');
      return;
    }
    clearTimeout(suggestTimer.current);
    setOnlineSuggestions([]);
    if (/https?:\/\//i.test(kw) && window.electronAPI?.resolveShareLink) {
      const request = ++requestVersion.current;
      pendingSearch.current = { key: JSON.stringify(['share', kw]), request };
      setLoading(true);
      setError('');
      setSearchWarning('');
      try {
        const parsed = await window.electronAPI.resolveShareLink(kw);
        if (request !== requestVersion.current) return;
        if (!parsed?.success || !parsed?.seriesId) {
          setError(parsed?.error || '未能识别分享链接中的短剧信息，请确认链接完整');
          return;
        }
        const resolved = await window.electronAPI.searchResolve(parsed.seriesId, { contentType: parsed.contentType });
        if (request !== requestVersion.current) return;
        if (resolved?.success && resolved.data) {
          const handler = onViewSeries || onSelectSeries;
          await handler?.({
            ...resolved.data,
            description: [resolved.data.description, resolved.data.intro, resolved.data.series_intro]
              .find(value => typeof value === 'string' && value.trim())?.trim() || '',
          });
        } else {
          setError(resolved?.error || '拉取分集失败');
        }
      } catch (e) {
        if (request === requestVersion.current) setError(e?.message || '分享链接解析失败，请重试');
      } finally {
        if (pendingSearch.current?.request === request) pendingSearch.current = null;
        if (request === requestVersion.current) setLoading(false);
      }
      return;
    }
    const key = JSON.stringify([source, kw]);
    if (pendingSearch.current?.key === key) return;
    const request = ++requestVersion.current;
    pendingSearch.current = { key, request };
    metricsVersion.current++;
    metricsAttempted.current.clear();
    setMetricsById({});
    setPickingId('');
    setLoading(true);
    setError('');
    setSearchWarning('');
    setResults(null);
    setPageTitle('');
    setMore({}); setMoreError(''); setMoreLoading(false); cancelMore();
    setSearchedKeyword(kw);
    const sources = source === 'all' ? mediaSources.map(item => item.id) : [source];
    const settled = new Array(sources.length);
    const preliminary = new Array(sources.length);
    const publishPartial = () => {
      if (request !== requestVersion.current) return;
      const merged = [], nextMore = {};
      sources.forEach((searchSource, index) => {
        const entry = settled[index] || preliminary[index];
        if (entry?.status !== 'fulfilled') return;
        merged.push(...(entry.value.results || []).map(item => ({ ...item, source: searchSource })));
        if (entry.value.channel && entry.value.channel !== 'dom' && entry.value.hasMore) {
          nextMore[searchSource] = { channel: entry.value.channel, cursor: entry.value.cursor || null, page: entry.value.page || 1, hasMore: true };
        }
      });
      if (merged.length) setResults(rankSearchResults(merged, kw));
      if (sources.length === 1) setPageTitle((settled[0] || preliminary[0])?.value?.pageTitle || '');
      // Do not offer pagination until every source has settled; otherwise the button can shift under the user.
      if (sources.every((_, index) => settled[index])) setMore(nextMore);
    };
    const supportsProgressive = typeof window.electronAPI?.onSearchSeriesUpdate === 'function';
    progressiveSearchRef.current = supportsProgressive ? { request, sources, settled, preliminary, publishPartial } : null;
    const applyResponses = (timedOut) => {
      const merged = [], failures = [], warnings = [], nextMore = {};
      sources.forEach((searchSource, index) => {
        const entry = settled[index];
        if (!entry) {
          if (timedOut) failures.push(`${mediaSourceLabel(searchSource, mediaSources)}：搜索超时，未返回结果`);
          return;
        }
        if (entry.status === 'fulfilled') {
          merged.push(...(entry.value.results || []).map(item => ({ ...item, source: searchSource })));
          if (entry.value.partial) warnings.push(`${mediaSourceLabel(searchSource, mediaSources)}：${entry.value.error || '补充搜索未完成，可稍后重试。'}`);
          if (entry.value.meta?.relaxed) warnings.push(`${mediaSourceLabel(searchSource, mediaSources)}：没有完整剧名匹配，已用「${entry.value.meta.relaxedQuery}」补搜。`);
          if (entry.value.meta?.newRelease && entry.value.via !== 'app-new') warnings.push(`${mediaSourceLabel(searchSource, mediaSources)}：官网暂未返回同名结果，已从 App 上新补搜到 ${entry.value.meta.newRelease} 部。`);
          if (sources.length === 1) setPageTitle(entry.value.pageTitle || '');
          if (entry.value.channel && entry.value.channel !== 'dom' && entry.value.hasMore) {
            nextMore[searchSource] = { channel: entry.value.channel, cursor: entry.value.cursor || null, page: entry.value.page || 1, hasMore: true };
          }
        } else {
          failures.push(`${mediaSourceLabel(searchSource, mediaSources)}：${entry.reason?.message || '搜索失败'}`);
        }
      });
      rememberCatalogTitles(merged);
      if (settled.some(entry => entry?.status === 'fulfilled')) {
        try {
          setHistory(saveSearchTerm(kw));
          setHistoryError('');
        } catch {
          setHistoryError('搜索结果已显示，但本机搜索历史保存失败。');
        }
      }
      setResults(rankSearchResults(merged, kw));
      setMore(nextMore);
      setSearchWarning(warnings.join('；'));
      if (failures.length) setError(`${failures.join('；')}。${merged.length ? '已显示其他来源的结果。' : ''}请重试或切换来源。`);
    };
    const safety = setTimeout(() => {
      if (request !== requestVersion.current) return;
      requestVersion.current++;
      pendingSearch.current = null;
      progressiveSearchRef.current = null;
      applyResponses(true);
      setLoading(false);
    }, SEARCH_SAFETY_TIMEOUT_MS);
    try {
      // 每个来源完成就记下来；总超时到达时仍能展示已完成来源的结果。
      const responses = await Promise.allSettled(sources.map((searchSource, index) => window.electronAPI.searchSeries(
        kw,
        supportsProgressive && searchSource === 'hongguo'
          ? { source: searchSource, progressive: true, requestId: request }
          : { source: searchSource },
      )
        .then(res => {
          if (!res?.success) throw new Error(res?.error || '搜索失败，请重试');
          const entry = { status: 'fulfilled', value: res };
          settled[index] = entry;
          publishPartial();
          return entry;
        })
        .catch(error => {
          const entry = { status: 'rejected', reason: error };
          settled[index] = entry;
          publishPartial();
          throw error;
        })));
      if (request !== requestVersion.current) return;
      responses.forEach((entry, index) => { settled[index] ||= entry; });
      applyResponses(false);
    } catch (e) {
      if (request !== requestVersion.current) return;
      // allSettled 通常不会 reject；保留防御路径，避免同步异常留下空转圈。
      settled.forEach((entry, index) => { if (!entry) settled[index] = { status: 'rejected', reason: e }; });
      applyResponses(false);
    } finally {
      clearTimeout(safety);
      if (progressiveSearchRef.current?.request === request) progressiveSearchRef.current = null;
      if (pendingSearch.current?.request === request) pendingSearch.current = null;
      if (request === requestVersion.current) setLoading(false);
    }
  };

  // 选中某部剧 -> 拉取完整分集 -> 交给下载页（未上线预告剧集直接进入详情页以支持收藏/追更/预约）
  const pick = async (item, viewDetails = false) => {
    const request = ++requestVersion.current;
    pendingSearch.current = null;
    setLoading(false);
    setPickingId(item.series_id);
    setError('');
    const buildUpcomingFallback = () => ({
      series_id: String(item.series_id),
      series_title: item.series_title,
      cover: item.cover || '',
      description: [item.description, item.intro, item.series_intro]
        .find(value => typeof value === 'string' && value.trim())?.trim() || '',
      total: 0,
      episodes: [],
      upcoming: true,
      preview_badge: item.preview_badge || '预告',
      schedule_text: item.schedule_text || '',
      schedule_publish_time: item.schedule_publish_time || 0,
      source: item.source || 'hongguo',
    });
    try {
      if (item.upcoming === true) {
        await (viewDetails ? onViewSeries : onSelectSeries)(buildUpcomingFallback());
        return;
      }
      const res = await window.electronAPI.searchResolve(item.series_id, { contentType: item.content_type });
      if (request !== requestVersion.current) return;
      if (res && res.success && res.data) {
        await (viewDetails ? onViewSeries : onSelectSeries)({
          ...res.data,
          cover: res.data.cover || item.cover || '',
          description: [res.data.description, res.data.intro, res.data.series_intro, item.description, item.intro, item.series_intro]
            .find(value => typeof value === 'string' && value.trim())?.trim() || '',
        });
      } else {
        setError((res && res.error) || '拉取分集失败');
      }
    } catch (e) {
      if (request === requestVersion.current) setError('拉取分集异常: ' + e.message);
    } finally {
      if (request === requestVersion.current) setPickingId('');
    }
  };

  const showBrowser = async () => {
    try {
      const term = (searchedKeyword || keyword).trim();
      const sourceUrl = term ? `https://hongguoduanju.com/search/${encodeURIComponent(term)}` : undefined;
      const res = await window.electronAPI.searchWindowShow(true, sourceUrl);
      if (res?.success === false) throw new Error(res.error || '来源页面打开失败');
    } catch (e) { setError(e.message || '来源页面打开失败，请重试'); }
  };

  const loadMore = async () => {
    const entries = Object.entries(more).filter(([, state]) => state.hasMore);
    const kw = searchedKeyword.trim();
    if (!active || sourcesLoading || moreRequest.current || !kw || !entries.length) return;
    const request = { responses: new Map(), timer: null };
    moreRequest.current = request;
    setMoreLoading(true); setMoreError('');
    const finish = (timedOut = false) => {
      if (moreRequest.current !== request) return;
      cancelMore();
      const nextMore = { ...more }, additions = [], errors = [];
      for (const [searchSource, state] of entries) {
        const response = request.responses.get(searchSource);
        if (response?.success) {
          additions.push(...(response.results || []).map(item => ({ ...item, source: searchSource })));
          if (response.hasMore) nextMore[searchSource] = { channel: response.channel || state.channel, cursor: response.cursor || null, page: response.page || state.page + 1, hasMore: true };
          else delete nextMore[searchSource];
        } else {
          errors.push(`${mediaSourceLabel(searchSource, mediaSources)}：${response?.error || (timedOut && !response ? '加载更多超时，请重试' : '加载更多失败')}`);
        }
      }
      if (additions.length) {
        setResults(prev => {
          const map = new Map((prev || []).map(item => [`${item.source}:${item.series_id}`, item]));
          for (const item of additions) {
            const key = `${item.source}:${item.series_id}`;
            const existing = map.get(key);
            map.set(key, existing ? { ...item, ...existing } : item);
          }
          return rankSearchResults([...map.values()], kw);
        });
      }
      setMore(nextMore);
      setMoreError(errors.join('；'));
      setMoreLoading(false);
    };
    // Preserve completed sources at the deadline; late IPC replies cannot alter the next request.
    request.timer = setTimeout(() => finish(true), SEARCH_SAFETY_TIMEOUT_MS);
    await Promise.all(entries.map(async ([searchSource, state]) => {
      let response;
      try {
        response = await window.electronAPI.searchSeriesMore(kw, { source: searchSource, channel: state.channel, cursor: state.cursor, page: state.page + 1 });
      } catch (error) { response = { success: false, error: error.message }; }
      if (moreRequest.current === request) request.responses.set(searchSource, response);
    }));
    finish();
  };

  const matchedCount = results ? results.filter(item => item.relevance < 2).length : 0;

  const primaryResults = matchedCount ? results.filter(item => item.relevance < 2) : results;
  const secondaryResults = matchedCount ? results.filter(item => item.relevance >= 2) : [];
  const sourcePicker = <label className="source-control"><select className="input-field" aria-label={t("短剧来源")} value={source} onChange={(e) => switchSource(e.target.value)}><option value="all">{t("全部来源")}</option>{mediaSources.map(({ id, label }) => <option key={id} value={id}>{id.startsWith('custom:') ? label : t(label)}</option>)}</select></label>;
  const renderMetrics = item => {
    const extra = item.source === 'hongguo' ? metricsById[item.series_id] : null;
    const rating = formatSearchRating(item.rating) || formatSearchRating(extra?.rating);
    const heat = formatSearchHeat(item) || formatSearchHeat(extra);
    const fav = formatFavoriteText(item.favorite_count) || formatFavoriteText(extra?.favorite_count);
    const play = formatPlayCountText(item.play_count) || formatPlayCountText(extra?.play_count);
    if (!rating && !heat && !fav && !play) return null;
    return <div className="search-card-metrics">
      {rating && <span className="badge-rating" title={t('评分')}>★ {fmtMetric(rating)}</span>}
      {heat && <span className="badge-heat" title={t('热度')}>{fmtMetric(heat)}</span>}
      {fav && <span className="badge-metric" title={t('收藏')}>{fmtMetric(fav)}</span>}
      {play && <span className="badge-metric" title={t('播放')}>{fmtMetric(play)}</span>}
    </div>;
  };
  const renderResults = items => <div className="search-grid">
    {items.map((item) => {
      const extra = item.source === 'hongguo' ? metricsById[item.series_id] : null;
      const epText = formatEpisodeText(item) || formatEpisodeText(extra);
      return (
      <div className="search-card-item" key={`${item.source}:${item.series_id}`}>
      <button
        type="button"
        disabled={pickingId !== ''}
        className={`search-card ${pickingId === item.series_id ? 'picking' : ''}`}
        onClick={() => pickingId === '' && pick(item)}
        title={`${t(onViewSeries ? '点击播放' : '点击查看并下载')}: ${tc(item.series_title)}`}
      >
        <div className="search-cover">
          <div className="cover-placeholder">
            <Film size={22} />
          </div>
          {item.cover && <img src={item.cover} alt={tc(item.series_title)} loading="lazy" decoding="async"
            onError={event => { event.currentTarget.hidden = true; }} />}
          {epText && <span className="search-ep-badge">{t(epText)}</span>}
        </div>
        <div className="search-card-body">
          <div className="search-card-title">{tc(item.series_title)}</div>
          {renderMetrics(item)}
          <div className="search-card-sub">
            {pickingId === item.series_id ? (
              <>
                <RefreshCw size={13} className="spin" />{t(" 正在拉取分集…")}</>
            ) : (
              <><span className="badge">{t(mediaSourceLabel(item.source, mediaSources))}</span>{item.upcoming && <span className="badge-preview">{t(item.preview_badge || '预告')}</span>}{item.new_release && <span className="badge-new">{t(item.released_today ? '今日上新' : 'App 新剧')}</span>}{item.upcoming && item.schedule_text ? <span className="search-schedule-text">{tc(t(item.schedule_text))}</span> : null}</>
            )}
          </div>
        </div>
      </button>
      {onViewSeries && <button className="mobile-drama-details" disabled={pickingId !== ''} aria-label={t(`详情与下载：${tc(item.series_title)}`)} onClick={() => pick(item, true)}>{t("详情与下载")}</button>}
      </div>
      );
    })}
  </div>;

  return (
    <div className="hongguo-card search-form-card">
      <div className="card-header-title">
        <Search size={18} />
        <span>{t("搜索短剧")}</span>
      </div>

      {sourcesError && <p className="settings-hint" role="status">{t("来源列表更新失败，暂用上次列表；可在设置重新保存来源后重试。")}</p>}
      <div className="input-group search-form-row">
        <input
          type="text"
          className="input-field"
          aria-label={t("搜索短剧名称")}
          aria-describedby="search-suggestions-hint"
          ref={inputRef}
          list="local-search-suggestions"
          autoComplete="off"
          placeholder={t("输入剧名、关键词或粘贴分享链接")}
          value={keyword}
          onChange={(e) => changeKeyword(e.target.value)}
          onKeyDown={(e) => isSubmitKey(e) && doSearch()}
        />
        {mediaSources.length > 1 && sourcePicker}
        <button className="btn btn-primary" onClick={doSearch} disabled={loading || sourcesLoading}>
          {loading ? (
            <>
              <RefreshCw size={16} className="spin" />
              <span>{t("搜索中...")}</span>
            </>
          ) : (
            <>
              <Search size={16} />
              <span>{t("搜索")}</span>
            </>
          )}
        </button>
      </div>
      <datalist id="local-search-suggestions">
        {suggestions.map(({ term, source: origin }) => <option key={term} value={term} label={origin} />)}
      </datalist>
      <p className="settings-hint search-suggestions-hint" id="search-suggestions-hint">{t("支持输入剧名、关键词或粘贴手机分享链接；输入时自动联想。")}</p>
      {history.length > 0 && <div className="search-history">
        <div className="search-history-heading">
          <span>{t("本机搜索历史")}</span>
          <button type="button" className="btn btn-outline btn-sm search-history-clear" onClick={clearHistory}>{t("清除历史")}</button>
        </div>
        <div className="search-history-terms">{history.map((term) => <span className="search-history-term" key={term}><button type="button" className="btn-chip" title={term} onClick={() => { changeKeyword(term); inputRef.current?.focus(); }}>{term}</button><button type="button" className="search-history-remove" aria-label={t(`删除搜索历史：${term}`)} title={t("删除这条搜索历史")} onClick={() => removeHistory(term)}>×</button></span>)}</div>
      </div>}
      {historyError && <p className="search-history-error" role="alert">{t(historyError)}</p>}

      {error && <div className="alert alert-error" role="alert">{t(error)}</div>}
      {searchWarning && <p className="settings-hint" role="status">{t(searchWarning)}{t(" 已显示本次查到的结果。")}</p>}

      {results && results.length === 0 && !loading && !error && (
        <div className="search-empty">
          <p>{t("没有找到相关短剧")}{t(pageTitle ? `（页面标题：${pageTitle}）` : '')}</p>
          <div className="search-empty-actions">
            {source === 'hongguo' && <button className="btn btn-outline" onClick={showBrowser}>
              <ExternalLink size={15} />{t("打开来源页面")}</button>}
            {source === 'hongguo' && onSwitchToInput && (
              <button className="btn btn-outline" onClick={onSwitchToInput}>{t("改用链接 / ID 下载")}</button>
            )}
          </div>
        </div>
      )}

      {results && results.length > 0 && (
        <>
          <h3 className="search-count">{t(matchedCount ? "标题匹配" : "搜索结果")} · {primaryResults.length}</h3>
          {renderResults(primaryResults)}
          {secondaryResults.length > 0 && <details className="search-secondary">
            <summary>{t("其他结果")} · {secondaryResults.length}</summary>
            {renderResults(secondaryResults)}
          </details>}
          {Object.values(more).some(state => state.hasMore) && (
            <div className="search-more">
              <button type="button" className="btn btn-outline" disabled={moreLoading} onClick={loadMore}>
                {t(moreLoading ? '加载中…' : '加载更多')}
              </button>
              {moreError && <span role="alert">{t(moreError)}</span>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default SearchPanel;
