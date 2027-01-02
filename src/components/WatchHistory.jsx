import * as i18n from '../i18n';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Play, RefreshCw, Clock, Search } from './icons';
import './WatchHistory.css';
import { groupHistory, historyGroupSuggestions } from './historyGroups.mjs';
import { RollingNumber } from './SoftControls';
import { formatRatingText, formatHeatText, formatFavoriteText, formatPlayCountText } from './seriesMetrics.mjs';

const { t, useLanguage, getLanguage } = i18n;
const tc = value => (typeof i18n.tc === 'function' ? i18n.tc(value) : value);
const matchesDramaQuery = (text, query) => (typeof i18n.matchesDramaQuery === 'function'
  ? i18n.matchesDramaQuery(text, query)
  : (!String(query || '').trim() || String(text || '').toLowerCase().includes(String(query || '').trim().toLowerCase())));
const fmtMetric = value => (typeof i18n.translateMetric === 'function' ? i18n.translateMetric(value) : t(value));

// 基于 useRef 的轻量记忆化，兼容未注入 useMemo 的精简测试运行时
function useRefMemo(factory, deps) {
  const ref = useRef(null);
  if (!ref.current || ref.current.deps.length !== deps.length || ref.current.deps.some((v, i) => !Object.is(v, deps[i]))) {
    ref.current = { deps, value: factory() };
  }
  return ref.current.value;
}

const PREFERENCES_KEY = 'hongguo:watch-history-preferences';
const ACCOUNT_VIEW_KEY = 'hongguo:account-history-view';
const CARD_SIZE_KEY = 'hongguo:history-card-size';
const CARD_SIZES = ['small', 'standard', 'large'];
const OFFICIAL_SEASONS_TTL = 10 * 60 * 1000;

export default function WatchHistory({ active = true, embedded = false, topTabs = null, onNavigate, accountLibrary, onOpenDetail }) {
  useLanguage();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [accountSignedIn, setAccountSignedIn] = useState(false);
  const [refreshingAccount, setRefreshingAccount] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [query, setQuery] = useState('');
  const [view, setView] = useState(() => {
    try { return window.localStorage.getItem(ACCOUNT_VIEW_KEY) === 'list' ? 'list' : 'cards'; }
    catch { return 'cards'; }
  });
  const [cardSize, setCardSize] = useState(() => {
    try {
      const saved = window.localStorage.getItem(CARD_SIZE_KEY);
      return CARD_SIZES.includes(saved) ? saved : 'standard';
    } catch { return 'standard'; }
  });
  const [opening, setOpening] = useState('');
  const [removing, setRemoving] = useState('');
  const [clearingAll, setClearingAll] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);
  const noticeTimer = useRef(null);
  const showNotice = (text, type = 'info', duration) => {
    if (typeof clearTimeout === 'function') clearTimeout(noticeTimer.current);
    setNotice(text ? { text, type } : null);
    if (text && typeof setTimeout === 'function') {
      const ms = duration ?? (type === 'error' || type === 'warning' ? 4500 : 3200);
      noticeTimer.current = setTimeout(() => setNotice(null), ms);
    }
  };
  useEffect(() => () => { if (typeof clearTimeout === 'function') clearTimeout(noticeTimer.current); }, []);
  const [expanded, setExpanded] = useState({});
  const [failedCovers, setFailedCovers] = useState({});
  const [decisions, setDecisions] = useState(() => {
    try { const value = JSON.parse(localStorage.getItem('hongguo:history-groups')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; }
  });
  const decide = (id, target) => {
    const next = { ...decisions };
    if (target === null) {
      const remaining = groupHistory(rows, decisions).find(items => items.some(row => row.series_id === id))?.filter(row => row.series_id !== id) || [];
      // Keep the new anchor manual so its automatic family cannot absorb other rows.
      for (const row of remaining) if (next[row.series_id] === id) next[row.series_id] = remaining[0].series_id;
    }
    if (target === undefined) delete next[id]; else next[id] = target;
    try { localStorage.setItem('hongguo:history-groups', JSON.stringify(next)); setDecisions(next); }
    catch { setError('分组未能保存，请检查本地存储后重试'); }
  };
  const [filter, setFilter] = useState('all');
  const [preferences, setPreferences] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(PREFERENCES_KEY));
      return {
        scope: ['all', 'latest', 'unfinished', 'skip-completed-low'].includes(saved?.scope) ? saved.scope : 'all',
        hideLowSeasons: saved?.hideLowSeasons === true,
      };
    } catch { return { scope: 'all', hideLowSeasons: false }; }
  });
  const { scope, hideLowSeasons } = preferences;
  const [progress, setProgress] = useState(null);
  const request = useRef(0);
  const openingRef = useRef(false);
  const openingRequest = useRef(0);
  const seasonRequest = useRef(null);
  const [seasonPanel, setSeasonPanel] = useState(null);
  const [reservingSeasonId, setReservingSeasonId] = useState('');
  const [seasonReserveError, setSeasonReserveError] = useState('');
  const pendingReservations = accountLibrary?.lists?.pendingReservations;
  const reservations = pendingReservations?.loaded ? pendingReservations : accountLibrary?.lists?.reservation;
  const sessionId = accountLibrary?.sessionId;
  const watchReservations = accountLibrary?.watch;
  const hasUpcomingSeason = seasonPanel?.results?.some(season => season.upcoming && season.reservationId) === true;
  const groups = useRefMemo(() => groupHistory(rows, decisions), [rows, decisions]);
  const groupById = useRefMemo(() => new Map(groups.flatMap(items => items.map(row => [row.series_id, items]))), [groups]);
  const suggestionsByGroup = useRefMemo(() => new Map(groups.map(items => [items, historyGroupSuggestions(items)])), [groups]);
  const listedGroups = useRefMemo(() => groups.map(items => hideLowSeasons && !expanded[items[0].series_id] ? items.slice(0, 1) : items), [groups, hideLowSeasons, expanded]);
  const listedRows = useRefMemo(() => listedGroups.flat(), [listedGroups]);
  const listedHeadIds = useRefMemo(() => new Set(listedGroups.map(items => (
    items.reduce((latest, item) => (!latest || item.updatedAt > latest.updatedAt ? item : latest), null)?.series_id
  )).filter(Boolean)), [listedGroups]);
  const isPendingRow = row => {
    if (row.unreadEpisodes > 0 || row.hasPendingOfficialSequel === true) return true;
    const group = groupById.get(row.series_id);
    return !!group && listedHeadIds.has(row.series_id) && !!suggestionsByGroup.get(group)?.hasUnreadSequels;
  };
  const completedCount = useRefMemo(() => listedRows.filter(row => row.completed === true).length, [listedRows]);
  const pendingCount = useRefMemo(() => listedRows.filter(isPendingRow).length, [listedRows, groupById, listedHeadIds, suggestionsByGroup]);
  const visibleRows = useRefMemo(() => {
    const normalizedQuery = query.trim();
    return listedGroups.map(items => items
      .filter(row => {
        const matchesFilter = filter === 'all'
          || (filter === 'pending' ? isPendingRow(row) : (row.completed === true) === (filter === 'completed'));
        return matchesFilter && (!normalizedQuery || matchesDramaQuery(row.series_title, normalizedQuery));
      })
      .sort((a, b) => b.updatedAt - a.updatedAt))
      .filter(items => items.length).sort((a, b) => b[0].updatedAt - a[0].updatedAt).flat();
  }, [listedGroups, filter, query, groupById, listedHeadIds, suggestionsByGroup]);
  // 预计算每个分组在可见列表中的首条记录，消除渲染与恢复时的 O(N^2) 扫描
  const visibleHeadIds = useRefMemo(() => {
    const seenGroups = new Set();
    const heads = new Set();
    for (const item of visibleRows) {
      const grp = groupById.get(item.series_id);
      if (grp && !seenGroups.has(grp)) {
        seenGroups.add(grp);
        heads.add(item.series_id);
      }
    }
    return heads;
  }, [visibleRows, groupById]);
  const rowById = useRefMemo(() => new Map(rows.map(item => [item.series_id, item])), [rows]);

  const savePreferences = next => {
    setPreferences(next);
    try { window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next)); }
    catch { showNotice('本次选择已生效，但未能保存；重启后可能恢复默认。', 'warning'); }
  };

  const load = async () => {
    const version = ++request.current;
    try {
      const result = await window.electronAPI.getWatchHistory();
      if (version !== request.current) return;
      if (!result?.success) throw new Error(result?.error || '观看记录加载失败');
      setRows(result.results || []);
      setAccountSignedIn(result.accountSignedIn === true);
      setError('');
    } catch (failure) {
      if (version === request.current) setError(failure.message || '观看记录加载失败，请重试');
    } finally { if (version === request.current) setLoading(false); }
  };

  useLayoutEffect(() => {
    setOpening(''); openingRef.current = false;
    if (!active) {
      document.querySelector?.('.history-seasons-menu:popover-open')?.hidePopover?.();
      setSeasonPanel(null);
    }
    return () => { openingRequest.current++; openingRef.current = false; seasonRequest.current = null; };
  }, [active]);
  useEffect(() => {
    if (active) {
      load();
      void window.electronAPI.syncAccountProgress?.().catch(() => {});
    }
    else {
      document.querySelector?.('.history-menu:popover-open')?.hidePopover?.();
      if (typeof clearTimeout === 'function') clearTimeout(noticeTimer.current);
      setNotice(null);
    }
    return () => { request.current++; };
  }, [active]);
  useEffect(() => window.electronAPI.onWatchHistoryUpdated?.(() => { if (active) load(); }), [active]);
  useEffect(() => window.electronAPI.onAccountUpdated?.(() => { if (active) load(); }), [active]);
  useEffect(() => window.electronAPI.onWatchHistoryProgress?.(data => { if (active) setProgress(data); }), [active]);
  useEffect(() => window.electronAPI.onAccountProgressSyncStatus?.(data => setSyncError(data?.error || '')), []);
  useEffect(() => {
    if (active && hideLowSeasons && rows.length) {
      void window.electronAPI.syncHistoryOfficialSeasons?.().catch(() => {});
    }
  }, [active, hideLowSeasons, rows]);

  const refreshAccount = async () => {
    setRefreshingAccount(true); setError(''); showNotice('');
    try {
      const result = await window.electronAPI.getAccountHistory({ refresh: true });
      if (!result?.success) throw new Error(result?.error || '账号观看记录同步失败，请稍后重试。');
      await load();
      showNotice('已同步账号观看记录。', 'success');
    } catch (failure) {
      const msg = failure.message || '账号观看记录同步失败，请稍后重试。';
      if (rows.length) showNotice(msg, 'error'); else setError(msg);
    }
    finally { setRefreshingAccount(false); }
  };

  const checkUpdates = async () => {
    setChecking(true); showNotice(''); setError(''); setProgress(null);
    try {
      const result = await window.electronAPI.refreshWatchHistory({ scope });
      if (!result?.success) throw new Error(result?.error || '检查失败，请重试');
      await load();
      const msg = `已检查 ${result.checked} 部${result.failed ? `，${result.failed} 部未完成，可稍后重试` : ''}${result.remaining ? `；本次预算内还有 ${result.remaining} 部，点击继续检查` : ''}`;
      showNotice(msg, result.failed || result.remaining ? 'warning' : result.checked > 0 ? 'success' : 'info');
    } catch (failure) {
      const msg = failure.message || '检查失败，请重试';
      if (rows.length) showNotice(msg, 'error'); else setError(msg);
    }
    finally { setChecking(false); setProgress(null); }
  };

  const remove = async (row) => {
    setRemoving(row.series_id); setError(''); showNotice('');
    try {
      const result = await window.electronAPI.removeWatchHistory(row.series_id);
      if (!result?.success) throw new Error(result?.error || '移除失败，请重试');
      setRows(current => current.filter(item => item.series_id !== row.series_id));
      showNotice(`已移除《${row.series_title}》的观看记录，视频文件不受影响。`, 'info');
      void load();
    } catch (failure) {
      const msg = failure.message || '移除失败，请重试';
      if (rows.length) showNotice(msg, 'error'); else setError(msg);
    }
    finally { setRemoving(''); }
  };

  const clearAll = async () => {
    if (clearingAll || !window.electronAPI?.clearWatchHistory) return;
    setClearingAll(true); setError(''); showNotice('');
    try {
      const result = await window.electronAPI.clearWatchHistory();
      if (!result?.success) throw new Error(result?.error || '清空失败，请重试');
      setConfirmClearAll(false);
      setRows([]);
      showNotice(t('已清空 {0} 条观看记录，视频文件不受影响。', [result.count ?? rows.length]), 'info');
      void load();
    } catch (failure) {
      setConfirmClearAll(false);
      const msg = failure.message || '清空失败，请重试';
      if (rows.length) showNotice(msg, 'error'); else setError(msg);
    } finally {
      setClearingAll(false);
    }
  };

  useEffect(() => {
    if (active && sessionId && hasUpcomingSeason) return watchReservations?.('pendingReservations');
  }, [active, sessionId, hasUpcomingSeason, watchReservations]);

  const loadSeasons = async (seriesId, title = '') => {
    if (!active) return;
    setSeasonReserveError('');
    const previous = seasonRequest.current;
    if (previous?.id === seriesId && (previous.pending || previous.expiresAt > Date.now())) return;
    const pending = { id: seriesId, pending: true };
    seasonRequest.current = pending;
    setSeasonPanel({ id: seriesId, loading: true });
    try {
      const result = title
        ? await window.electronAPI.findSeriesSeasons(seriesId, { title })
        : await window.electronAPI.findSeriesSeasons(seriesId);
      if (seasonRequest.current !== pending) return;
      if (result?.official !== true || result.partial || !Array.isArray(result.results)) throw new Error();
      pending.expiresAt = Date.now() + OFFICIAL_SEASONS_TTL;
      setSeasonPanel({ id: seriesId, results: result.results, currentStatus: result.currentStatus || '' });
    } catch {
      if (seasonRequest.current === pending) setSeasonPanel({ id: seriesId, error: true });
    } finally {
      pending.pending = false;
    }
  };

  const changeSeasonReservation = async (season, value) => {
    if (!accountLibrary?.signedIn || reservingSeasonId) return;
    setReservingSeasonId(season.series_id);
    setSeasonReserveError('');
    try {
      const result = await accountLibrary.change({
        kind: 'reservation',
        value,
        item: { id: season.series_id, title: season.series_title, reservationId: season.reservationId, reservationSeries: true },
      });
      if (!result?.success && !result?.cancelled) setSeasonReserveError(result?.error || '红果账号操作失败，请稍后重试');
    } finally {
      setReservingSeasonId('');
    }
  };

  const resume = async (row, sequel = null, acknowledge = true) => {
    if (!active || openingRef.current) return;
    const version = ++openingRequest.current;
    openingRef.current = true;
    setOpening(row.series_id); setError('');
    try {
      if (sequel) {
        let result = await window.electronAPI.playSeries({ seriesId: sequel.series_id, vidIndex: 1 });
        if (!result?.success && version !== openingRequest.current) return;
        if (!result?.success && result?.code === 'SERIES_NOT_FOUND') {
          const detail = await window.electronAPI.searchResolve(sequel.series_id);
          if (version !== openingRequest.current) return;
          if (!detail?.success) throw new Error(detail?.error || '续作详情暂不可用');
          const episode = detail.data?.episodes?.find(item => !item.locked);
          if (!episode) throw new Error('续作暂时没有可播放的分集');
          result = await window.electronAPI.playSeries({ seriesId: sequel.series_id, vidIndex: episode.vid_index });
        }
        if (!result?.success) throw new Error(result?.error || '打开播放器失败');
      } else {
        const result = row.account
          ? await window.electronAPI.playAccountHistory(row.series_id, { merged: true })
          : await window.electronAPI.playSeries({ seriesId: row.series_id, vidIndex: row.vid_index, resume: true });
        if (!result?.success) throw new Error(result?.error || '打开播放器失败');
      }
      // Opening a season from the catalogue or a similar title leaves the original updates unread.
      if (!acknowledge || (sequel && row.similarSeries?.some(item => item.series_id === sequel.series_id))) return;
      const group = groupById.get(row.series_id) || [row];
      const acknowledgedRows = sequel || visibleHeadIds.has(row.series_id)
        ? group.filter(item => item === row || item.sequels?.some(candidate => !sequel || candidate.series_id === sequel.series_id))
        : [row];
      for (const target of acknowledgedRows) {
        if (target.hasLocal === false) continue;
        const resumedOriginal = !sequel && target === row;
        const snapshot = { total: resumedOriginal ? row.total : 0, sequelIds: sequel ? [sequel.series_id] : (target.sequels || []).map(item => item.series_id) };
        const acknowledged = await window.electronAPI.acknowledgeWatchUpdates(target.series_id, snapshot);
        if (!acknowledged?.success) throw new Error(acknowledged?.error || '更新标记保存失败');
        if (version === openingRequest.current) setRows(current => current.map(item => {
          if (item.series_id !== target.series_id) return item;
          const unreadEpisodes = resumedOriginal ? 0 : item.unreadEpisodes || 0;
          const unreadSequelIds = (item.unreadSequelIds || []).filter(id => !snapshot.sequelIds.includes(id));
          return { ...item, hasUpdates: unreadEpisodes > 0 || unreadSequelIds.length > 0, unreadEpisodes, unreadSequelIds };
        }));
      }
    } catch (failure) { if (version === openingRequest.current) setError(failure.message || '打开失败，请重试'); }
    finally { if (version === openingRequest.current) { setOpening(''); openingRef.current = false; } }
  };

  const emptyTitle = filter === 'pending'
    ? '暂无待观看的新集或续作'
    : hideLowSeasons
      ? filter === 'completed' ? '最高季里没有已看完的短剧' : '最高季里没有未看完的短剧'
      : filter === 'completed' ? '还没有已看完的短剧' : '没有未看完的短剧';

  const historyTools = (
    <div className="history-tools">
      {accountSignedIn && <button className="btn btn-outline" type="button" disabled={refreshingAccount} onClick={refreshAccount}>
        <RefreshCw size={14} className={refreshingAccount ? 'spin' : ''} />{t("同步账号记录")}
      </button>}
      <select className="history-scope" value={scope} onChange={event => savePreferences({ ...preferences, scope: event.target.value })} disabled={checking || loading} aria-label={t("批量检测范围")} title={t("批量检测范围")}>
        <option value="all">{t("全部记录")}</option>
        <option value="latest">{t("仅最高季")}</option>
        <option value="unfinished">{t("仅未看完")}</option>
        <option value="skip-completed-low">{t("排除已看完低季")}</option>
      </select>
      <button className="btn btn-outline" onClick={checkUpdates} disabled={checking || loading || !rows.some(row => row.hasLocal !== false)}>
        <RefreshCw size={14} className={checking ? 'spin' : ''} />{t(checking ? '正在检查更新…' : '检查更新')}
      </button>
      {rows.length > 0 && window.electronAPI?.clearWatchHistory && (
        <button type="button" className="btn btn-outline history-remove" disabled={checking || loading || clearingAll || !!removing}
          title={t("仅移除观看记录，不删除视频文件")} onClick={() => setConfirmClearAll(true)}>
          {t(clearingAll ? '清空中…' : '清空记录')}
        </button>
      )}
    </div>
  );

  const progressFilter = (
    <div className="history-filter" role="group" aria-label={t("观看进度筛选")}>
      {[
        ['all', '全部', listedRows.length],
        ['unfinished', '未看完', listedRows.length - completedCount],
        ['completed', '已看完', completedCount],
        ['pending', '待观看', pendingCount],
      ].map(([value, label, count]) => <button key={value} type="button" aria-pressed={filter === value} disabled={loading} onClick={() => setFilter(value)}><span>{t(label)}{' '}</span><RollingNumber value={count} /></button>)}
    </div>
  );

  const searchControl = (
    <label className="account-history-search">
      <Search size={15} aria-hidden="true" />
      <input type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label={t("搜索")} placeholder={t("输入剧名")} />
    </label>
  );

  const accountTools = (
    <div className="account-history-tools">
      {searchControl}
      {accountSignedIn && <div className="account-history-views" role="group" aria-label={t("显示方式")}>
        {['cards', 'list'].map(mode => <button type="button" key={mode} aria-pressed={view === mode} onClick={() => {
          setView(mode);
          try { window.localStorage.setItem(ACCOUNT_VIEW_KEY, mode); } catch {}
        }}>{t(mode === 'cards' ? '卡片' : '列表')}</button>)}
      </div>}
      {accountSignedIn && view === 'cards' && <div className="account-history-views history-card-sizes" role="group" aria-label={t("卡片大小")}>
        {[['small', '小'], ['standard', '中'], ['large', '大']].map(([size, label]) => <button type="button" key={size} aria-pressed={cardSize === size} onClick={() => {
          setCardSize(size);
          try { window.localStorage.setItem(CARD_SIZE_KEY, size); } catch {}
        }}>{t(label)}</button>)}
      </div>}
    </div>
  );

  const foldOption = (
    <label className="history-display-option" title={t("只调整当前列表；批量检测范围不变，也不会删除记录")}>
      <input type="checkbox" checked={hideLowSeasons} disabled={loading} onChange={event => savePreferences({ ...preferences, hideLowSeasons: event.target.checked })} />
      <span>{t("折叠同剧低季")}</span>
    </label>
  );

  return <section className={`history-container${embedded ? ' history-embedded' : ''}`} aria-labelledby={embedded ? undefined : 'history-title'} aria-label={embedded ? t('观看记录') : undefined}>
    {!embedded && <div className="history-header">
      <div className={accountSignedIn ? 'account-history-title' : 'duplicate-page-title'}>
        <h1 id="history-title">{t("观看记录")}</h1>
        {accountSignedIn && <span>{t("共 {0} 条观看记录", [rows.length])}</span>}
      </div>
      {historyTools}
    </div>}
    {embedded ? <div className="history-filter-bar history-filter-bar-merged library-unified-deck">
      {topTabs ? <>
        <div className="library-deck-head">
          {topTabs}
          {accountTools}
        </div>
        <div className="library-deck-sub">
          <div className="library-deck-sub-left">
            {progressFilter}
            {foldOption}
          </div>
          {historyTools}
        </div>
      </> : <>
        <div className="history-toolbar-top">
          {progressFilter}
          {accountTools}
        </div>
        <div className="history-toolbar-bottom">
          {foldOption}
          {historyTools}
        </div>
      </>}
    </div> : <div className="history-filter-bar">
      {progressFilter}
      {foldOption}
      {accountTools}
    </div>}
    {error && <div className="history-error" role="alert"><span>{t(error)}</span><button className="btn btn-outline btn-sm" onClick={load}>{t("重新加载")}</button></div>}
    {notice && <div className={`dm-toast dm-toast-${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'} onClick={() => showNotice('')}>{t(notice.text)}</div>}
    {accountSignedIn && syncError && <p className="history-hint" role="status">{t("账号进度同步未完成，将稍后重试。")}</p>}
    {checking && progress?.total > 0 && <p className="history-hint" role="status">{t("正在检查 ")}{t((progress.checked || 0) + (progress.failed || 0) + (progress.skipped || 0))} / {t(progress.total)}{progress.current ? `：${tc(progress.current)}` : ''}
    </p>}
    {t(loading ? <p role="status">{t("正在读取观看记录…")}</p> : !rows.length ? <div className="history-empty">
      <Clock size={30} /><h2>{t("还没有观看记录")}</h2>
      <button className="btn btn-primary" onClick={() => onNavigate?.('browse')}>{t("去发现短剧")}</button>
    </div> : !visibleRows.length ? <div className="history-empty" role="status">
      <Clock size={30} /><h2>{t(query.trim() ? '没有匹配的观看记录' : emptyTitle)}</h2>
      <button type="button" className="btn btn-outline" onClick={() => { setFilter('all'); setQuery(''); }}>{t("查看全部")}</button>
    </div> : <ul className="history-list" data-view={accountSignedIn ? view : 'list'} data-card-size={cardSize}>{visibleRows.map(row => {
      const cardView = accountSignedIn && view === 'cards';
      const group = groupById.get(row.series_id);
      const groupHeadId = group[0].series_id;
      const isHead = visibleHeadIds.has(row.series_id);
      const { hasUnreadSequels } = suggestionsByGroup.get(group);
      const hasUpdates = row.unreadEpisodes > 0 || row.hasPendingOfficialSequel === true || (isHead && hasUnreadSequels);
      const menuId = `history-actions-${row.series_id}`;
      const hasMenuItems = group.length > 1 || Object.hasOwn(decisions, row.series_id);
      const officialSeasons = typeof window.electronAPI.findSeriesSeasons === 'function'
        && /^[1-9]\d{5,29}$/.test(row.series_id);
      const seasonMenuId = `history-seasons-${row.series_id}`;
      const seasons = seasonPanel?.id === row.series_id ? seasonPanel : null;
      const updateErrors = [
        ["分集更新检查未完成：", row.lastEpisodeCheckError],
      ].filter(([, message]) => message);
      if (!updateErrors.length && row.lastCheckError) updateErrors.push(["更新检查未完成：", row.lastCheckError]);
      return <li className={`history-row ${!isHead ? 'history-child' : ''}`} key={row.series_id}>
      <div className="history-main">
      <button type="button" className="history-resume" onClick={() => onOpenDetail ? onOpenDetail({
        seriesId: row.series_id,
        title: row.series_title,
        cover: row.cover,
        vidIndex: row.vid_index,
        total: row.total,
        completed: row.completed === true,
        canPlay: true,
        onPlay: () => resume(row),
      }) : resume(row)} disabled={!active || !!opening || !!removing} aria-label={onOpenDetail
        ? t('查看《{0}》详情', [row.series_title])
        : row.vid_index > 0
          ? t(`继续观看 ${row.series_title} 第${row.vid_index}集${hasUpdates ? `，有更新${row.unreadEpisodes > 0 ? `，新增${row.unreadEpisodes}集` : ''}` : ''}`)
          : t('继续观看 {0}', [row.series_title])}>
        {row.cover && !failedCovers[row.series_id] ? <img className="history-cover" src={row.cover} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailedCovers(prev => prev[row.series_id] ? prev : { ...prev, [row.series_id]: true })} /> : <span className="history-cover history-cover-empty"><Play size={20} /></span>}
        <span className="history-copy">
          <span className="history-name">{hasUpdates && <span className="history-dot" role="img" aria-label={t("有更新")} />}{tc(row.series_title)}</span>
          <span className="history-progress">{row.vid_index > 0 && <>{t("看到第 ")}{t(row.vid_index)}{row.total > 0 && <>{t(" 集 / 共 ")}{t(row.total)}</>}{t(" 集 · ")}</>}{t(Math.floor((row.currentTime || 0) / 60))}:{t(String(Math.floor((row.currentTime || 0) % 60)).padStart(2, '0'))}</span>
          {(formatRatingText(row.rating) || formatHeatText(row) || formatFavoriteText(row.favorite_count) || formatPlayCountText(row.play_count)) && (
            <span className="history-time">{[
              formatRatingText(row.rating) ? `★ ${fmtMetric(formatRatingText(row.rating))}` : '',
              formatHeatText(row) ? fmtMetric(formatHeatText(row)) : '',
              formatFavoriteText(row.favorite_count) ? fmtMetric(formatFavoriteText(row.favorite_count)) : '',
              formatPlayCountText(row.play_count) ? fmtMetric(formatPlayCountText(row.play_count)) : '',
            ].filter(Boolean).join(' · ')}</span>
          )}
          <span className="history-time">{t(new Date(row.updatedAt).toLocaleString(getLanguage(), { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }))}{row.completed && <span className="history-completed">{t(" · 已看完")}</span>}</span>
          {t(decisions[row.series_id] === null ? <span className="history-group-state">{t("独立显示 · 手动")}</span> : group.length > 1 && group.some(item => Object.hasOwn(decisions, item.series_id)) && <span className="history-group-state">{t("手动分组")}</span>)}
          {row.unreadEpisodes > 0 && <span className="history-update">{t("新增 ")}{t(row.unreadEpisodes)}{t(" 集")}</span>}
        </span>
        {!cardView && !onOpenDetail && <span className="history-action"><Play size={15} />{t(opening === row.series_id ? '打开中…' : '继续观看')}</span>}
      </button>
      <div className="history-row-actions">
        {!cardView && onOpenDetail && <button type="button" className="btn btn-outline btn-sm history-action-btn" disabled={!active || !!opening || !!removing}
          aria-label={row.vid_index > 0
            ? t(`继续观看 ${row.series_title} 第${row.vid_index}集${hasUpdates ? `，有更新${row.unreadEpisodes > 0 ? `，新增${row.unreadEpisodes}集` : ''}` : ''}`)
            : t('继续观看 {0}', [row.series_title])}
          onClick={() => resume(row)}><Play size={14} />{t(opening === row.series_id ? '打开中…' : '继续观看')}</button>}
        {group.length > 1 && isHead && <button className="btn btn-outline btn-sm history-fold" aria-expanded={!hideLowSeasons || !!expanded[groupHeadId]} onClick={() => { if (!hideLowSeasons) savePreferences({ ...preferences, hideLowSeasons: true }); setExpanded(value => ({ ...value, [groupHeadId]: hideLowSeasons ? !value[groupHeadId] : false })); }}>{t(!hideLowSeasons || expanded[groupHeadId] ? '折叠组' : '展开组')}</button>}
        {!cardView && <button type="button" className="btn btn-outline btn-sm history-remove" disabled={!!removing || !!opening} aria-label={t(`移除观看记录《${row.series_title}》`)} title={t("仅移除观看记录，不删除视频文件")} onClick={() => remove(row)}>{t(removing === row.series_id ? '移除中…' : '移除')}</button>}
        {hasMenuItems && <>
          <button type="button" className="btn btn-outline btn-sm history-more" popovertarget={menuId}
            aria-label={t("更多操作")} title={t("更多操作")}><span aria-hidden="true">…</span></button>
          <div className="desktop-popover history-menu" id={menuId}
            popover="auto" onClick={event => {
              const button = event.target.closest('button');
              if (button && !button.disabled) event.currentTarget.hidePopover?.();
            }}>
          {group.length > 1 && <button className="btn btn-outline btn-sm" onClick={() => decide(row.series_id, null)}>{t("独立显示")}</button>}
          {Object.hasOwn(decisions, row.series_id) && <button className="btn btn-outline btn-sm" onClick={() => decide(row.series_id, undefined)}>{t("恢复自动分组")}</button>}
          </div>
        </>}
      </div>
      </div>
      {officialSeasons && <div className="history-related history-series">
        <button type="button" className="btn btn-outline btn-sm" popovertarget={seasonMenuId}
          disabled={!active || !!opening || !!removing} onClick={() => loadSeasons(row.series_id, row.series_title)}>{t('系列剧')}</button>
        <section className="desktop-popover history-seasons-menu" id={seasonMenuId} popover="auto" role="dialog" aria-label={t('系列剧')}>
          {seasons?.loading && <p role="status">{t('正在读取官方系列剧…')}</p>}
          {seasons?.error && <>
            <p role="status">{t('系列剧查询失败。')}</p>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => loadSeasons(row.series_id, row.series_title)}>{t('重新查找')}</button>
          </>}
          {seasons?.currentStatus === 'suspected_delisted' && (
            <div className="release-season-delisted-alert" role="status">
              <div className="release-season-delisted-title">
                <AlertCircle size={14} />
                <span>{t('当前预约季疑似官方已下架')}</span>
              </div>
              <p className="release-season-delisted-desc">
                {t(seasons?.results?.some(season => season.series_id !== row.series_id)
                  ? '官方系列中已未收录该季，后续上线可能性较低；以下为同系列可播剧集：'
                  : '官方系列中已未收录该季，后续上线可能性较低，且暂未找到其他可播季。')}
              </p>
            </div>
          )}
          {seasons?.results && (seasons.results.some(season => season.series_id !== row.series_id)
            ? <div className="history-seasons-list">{seasons.results.map(season => {
              const selected = season.series_id === row.series_id;
              if (!season.playable) {
                const canReserve = season.upcoming && !!season.reservationId && !selected;
                const reserved = canReserve && accountLibrary?.signedIn && reservations?.items?.some(item => !item.online && (
                  item.id === season.series_id || item.reservationId === season.reservationId || item.reservationId === season.series_id
                ));
                const action = !accountLibrary?.signedIn ? '登录后可预约' : reservingSeasonId === season.series_id ? '处理中…' : reserved ? '取消预约' : '预约';
                return <div key={season.series_id} className="player-season-unavailable" aria-current={selected ? 'true' : undefined}>
                  <div className="player-season-copy">
                    <span className="player-season-name">
                      {tc(season.series_title)}
                      <small>{t(season.upcoming ? '待上线' : '暂不可播放')}{reserved && <> · <span className="player-season-reserved">{t('已预约')}</span></>}</small>
                    </span>
                  </div>
                  {canReserve && <button type="button" className={`btn btn-sm player-season-reservation ${reserved ? 'btn-outline' : 'btn-primary'}`}
                    disabled={!accountLibrary?.signedIn || !!reservingSeasonId} onClick={() => void changeSeasonReservation(season, !reserved)}>{t(action)}</button>}
                </div>;
              }
              return <button type="button" key={season.series_id} className="btn btn-outline" aria-current={selected ? 'true' : undefined}
                disabled={selected || !active || !!opening || !!removing} onClick={event => {
                  event.currentTarget.closest('.history-seasons-menu')?.hidePopover?.();
                  const existing = rowById.get(season.series_id);
                  if (existing) void resume(existing);
                  else void resume(row, season, false);
                }}>
                {tc(season.series_title)}
              </button>;
            })}</div>
            : seasons.currentStatus !== 'suspected_delisted' && <p role="status">{t('暂未找到其他季。')}</p>)}
          {hasUpcomingSeason && accountLibrary?.signedIn && pendingReservations?.error && !reservations?.loaded && (
            <p role="status">{t('预约状态暂时无法读取。')} <button type="button" className="btn btn-outline btn-sm"
              onClick={() => accountLibrary.refresh('pendingReservations')}>{t('重新读取')}</button></p>
          )}
          {seasonReserveError && <p className="history-season-error" role="alert">{t(seasonReserveError)}</p>}
        </section>
      </div>}
      {!!updateErrors.length && <details className="history-related history-check-summary">
        <summary><AlertCircle size={14} />{t("检查未完成，可稍后重试")}</summary>
        {updateErrors.map(([label, message]) => <p className="history-check-error" key={label}>{t(label)}{t(message)}</p>)}
      </details>}
      {cardView && <div className="history-card-footer">
        <button type="button" className="btn btn-outline btn-sm history-card-cta" disabled={!active || !!opening || !!removing} onClick={() => resume(row)}>
          <Play size={14} />{t(opening === row.series_id ? '打开中…' : '继续观看')}
        </button>
        <button type="button" className="btn btn-outline btn-sm history-remove" disabled={!!removing || !!opening} aria-label={t(`移除观看记录《${row.series_title}》`)} title={t("仅移除观看记录，不删除视频文件")} onClick={() => remove(row)}>
          {t(removing === row.series_id ? '移除中…' : '移除')}
        </button>
      </div>}
    </li>; })}</ul>)}
    {confirmClearAll && (
      <div className="player-confirm-mask" onClick={() => !clearingAll && setConfirmClearAll(false)}>
        <div className="player-confirm" role="dialog" aria-modal="true" aria-labelledby="history-clear-title" tabIndex={-1} onClick={event => event.stopPropagation()}>
          <div className="player-confirm-title" id="history-clear-title">{t('清空观看记录')}</div>
          <p className="player-confirm-msg">{t('确定清空全部 {0} 条观看记录吗？仅移除观看记录，不会删除已下载的视频文件。', [rows.length])}</p>
          <div className="player-confirm-foot">
            <button type="button" className="btn btn-outline" disabled={clearingAll} onClick={() => setConfirmClearAll(false)}>{t('取消')}</button>
            <button type="button" className="btn btn-danger-solid" disabled={clearingAll} onClick={clearAll}>{t(clearingAll ? '清空中…' : '确认清空')}</button>
          </div>
        </div>
      </div>
    )}
  </section>;
}
