import { t, useLanguage } from '../i18n';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { publicDateKey, readLocalLibrary, removeLocalSeries, saveLocalSeries, subscribeLocalLibrary } from '../localLibrary';
import { EMPTY_ACCOUNT_LIST } from './useAccountLibrary';
import { AlertCircle, Cloud, HardDrive, Play } from './icons';
import './ReleaseCalendar.css';

const VIEWS = [
  ['recent', '全部已浏览'], ['favorites', '收藏'], ['like', '我的点赞'],
  ['reservation', '我的预约'], ['upcoming', '预约新剧'],
];
const COMPLETION_FILTERS = [['all', '全部'], ['watching', '未看完'], ['completed', '已看完']];
const UNGROUPED_FOLDER = '__ungrouped__';
const DISPLAY_KEY = 'hongguo:release-calendar-display';
const DISPLAY_MODES = [['cards', '卡片'], ['list', '列表']];
const OFFICIAL_SEASONS_TTL = 10 * 60 * 1000;
const OFFICIAL_SERIES_ID_RE = /^[1-9]\d{5,29}$/;

export default function ReleaseCalendar({ onPlay, opening = '', active = true, accountLibrary, embedded = false, topTabs = null, viewOverride = '', onOpenDetail }) {
  useLanguage();
  const [library, setLibrary] = useState(readLocalLibrary);
  const [chosenView, setChosenView] = useState('recent');
  const [chosenFolder, setChosenFolder] = useState('');
  const [folderEditor, setFolderEditor] = useState(null); // { mode: 'create'|'rename', id?, name }
  const [folderBusy, setFolderBusy] = useState(false);
  const [completionFilter, setCompletionFilter] = useState('all');
  const [reservationTab, setReservationTab] = useState('online'); // 'online' | 'pending' | 'upcoming'
  const [display, setDisplay] = useState(() => {
    try { return window.localStorage.getItem(DISPLAY_KEY) === 'list' ? 'list' : 'cards'; }
    catch { return 'cards'; }
  });
  const [chosenMonth, setChosenMonth] = useState('');
  const [catalogMeta, setCatalogMeta] = useState(() => new Map());
  const [progressById, setProgressById] = useState(() => new Map());
  const [feedback, setFeedback] = useState('');
  const seasonRequest = useRef(null);
  const seasonsCache = useRef(new Map());
  const [seasonPanel, setSeasonPanel] = useState(null);
  const [confirmedDelisted, setConfirmedDelisted] = useState(() => new Set());
  const [reservingSeasonId, setReservingSeasonId] = useState('');
  const [seasonReserveError, setSeasonReserveError] = useState('');
  const signedIn = accountLibrary?.signedIn === true;
  const ready = accountLibrary?.ready !== false;
  const sessionId = accountLibrary?.sessionId;
  const watch = accountLibrary?.watch;
  const effectiveChosenView = viewOverride
    ? (viewOverride === 'reservation' && reservationTab === 'upcoming' ? 'upcoming' : viewOverride)
    : chosenView;
  const view = signedIn || effectiveChosenView === 'favorites' ? effectiveChosenView : 'recent';
  const reservationOnline = reservationTab !== 'pending';
  const favoritesOnly = view === 'favorites';
  const localView = view === 'recent' || favoritesOnly;
  const kind = localView ? 'favorite' : view;
  const cloud = accountLibrary?.lists[kind] || EMPTY_ACCOUNT_LIST;
  const reservations = accountLibrary?.lists.reservation || EMPTY_ACCOUNT_LIST;
  const pendingReservationsList = accountLibrary?.lists?.pendingReservations;
  const seasonReservations = pendingReservationsList?.loaded ? pendingReservationsList : reservations;
  const hasUpcomingSeason = seasonPanel?.results?.some(season => season.upcoming && season.reservationId) === true;
  const releasedReservations = reservations.items.filter(item => item.online);
  const pendingReservations = reservations.items.filter(item => !item.online);
  const pending = new Set(pendingReservations.map(item => item.reservationId));

  const hideOpenSeasonPopover = () => {
    if (typeof document !== 'undefined') {
      document.querySelector?.('.release-seasons-menu:popover-open')?.hidePopover?.();
    }
  };

  useEffect(() => subscribeLocalLibrary(setLibrary), []);
  useLayoutEffect(() => {
    if (!active) {
      hideOpenSeasonPopover();
      setSeasonPanel(null);
      seasonRequest.current = null;
    }
    return () => { seasonRequest.current = null; };
  }, [active]);
  useEffect(() => {
    setFeedback('');
    if (sessionId && active && watch) {
      const stop = watch(kind);
      const stopReservations = kind === 'upcoming' ? watch('reservation') : undefined;
      return () => { stop(); stopReservations?.(); };
    }
  }, [active, kind, sessionId, watch]);
  useEffect(() => {
    hideOpenSeasonPopover();
    setSeasonPanel(null);
    seasonRequest.current = null;
  }, [view, reservationTab]);
  useEffect(() => {
    if (active && sessionId && hasUpcomingSeason && watch) return watch('pendingReservations');
  }, [active, sessionId, hasUpcomingSeason, watch]);
  useEffect(() => {
    if (!active || !window.electronAPI?.getWatchHistory) return;
    let cancelled = false;
    const loadProgress = () => {
      window.electronAPI.getWatchHistory().then(result => {
        if (cancelled || !Array.isArray(result?.results)) return;
        setProgressById(new Map(result.results.map(item => [String(item.series_id), item])));
      }).catch(() => {});
    };
    loadProgress();
    const unsubscribe = window.electronAPI.onWatchHistoryUpdated?.(() => loadProgress());
    return () => { cancelled = true; unsubscribe?.(); };
  }, [active]);
  const needsCatalogMeta = library.items.some(item => !item.cover)
    || cloud.items.some(item => !item.title || !item.cover);
  useEffect(() => {
    if (!needsCatalogMeta || !window.electronAPI?.getSeriesList) return;
    let cancelled = false;
    window.electronAPI.getSeriesList().then(items => {
      if (!cancelled && Array.isArray(items)) {
        setCatalogMeta(new Map(items.map(item => [String(item.series_id), { title: item.series_title || '', cover: item.cover || '' }])));
      }
    }).catch(() => {}); // Missing local metadata leaves the poster placeholder available.
    return () => { cancelled = true; };
  }, [needsCatalogMeta]);
  const matchesCompletion = item => {
    if (!localView || completionFilter === 'all') return true;
    const progress = progressById.get(String(item.id));
    const completed = progress?.completed === true;
    return completionFilter === 'completed' ? completed : !completed;
  };
  const rows = useMemo(() => library.items.map(item => ({ ...item, cover: item.cover || catalogMeta.get(String(item.id))?.cover || '', date: publicDateKey(item.published_at) })), [library.items, catalogMeta]);
  const localById = useMemo(() => new Map(rows.map(item => [item.id, item])), [rows]);
  const dated = rows.filter(item => item.date).sort((a, b) => b.date.localeCompare(a.date));
  const filtered = rows.filter(item => (!favoritesOnly || item.favorite) && matchesCompletion(item));
  const months = [...new Set(filtered.filter(item => item.date).map(item => item.date.slice(0, 7)))].sort().reverse();
  const month = months.includes(chosenMonth) ? chosenMonth : months[0] || '';
  const monthItems = filtered.filter(item => item.date.startsWith(`${month}-`)).sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title, 'zh-CN'));
  const days = [...new Set(monthItems.map(item => item.date))];
  const undated = filtered.filter(item => !item.date);
  const favoritesCount = rows.filter(item => item.favorite).length;
  const cloudIds = new Set(cloud.items.map(item => item.id));

  const folderCatalog = useMemo(() => {
    if (!favoritesOnly) return [];
    const byId = new Map();
    for (const folder of cloud.folders || []) {
      if (folder?.id && folder?.name && !byId.has(String(folder.id))) {
        byId.set(String(folder.id), { ...folder, id: String(folder.id) });
      }
    }
    for (const item of cloud.items) {
      for (const membership of item.folderMemberships || []) {
        const fid = String(membership?.folderId || '');
        if (fid && membership?.folderName && !byId.has(fid)) {
          byId.set(fid, { id: fid, name: membership.folderName });
        }
      }
    }
    return [...byId.values()];
  }, [favoritesOnly, cloud.folders, cloud.items]);

  const change = async (type, item, value, move = false) => {
    setFeedback('');
    const result = await accountLibrary.change({ kind: type, item, value, move });
    if (!result.success && !result.cancelled) setFeedback(result.error);
  };

  const moveFavoriteFolder = async (item, targetFolderId) => {
    setFeedback('');
    const result = await accountLibrary.change({ kind: 'favorite', item, action: 'moveFolder', targetFolderId });
    if (!result.success && !result.cancelled) setFeedback(result.error);
  };

  const canManageFolders = signedIn && favoritesOnly && !!window.electronAPI?.createAccountFolder;

  const submitFolderEditor = async event => {
    event?.preventDefault?.();
    if (!folderEditor || folderBusy) return;
    const name = folderEditor.name.trim();
    if (!name) { setFeedback('收藏夹名称不能为空'); return; }
    setFolderBusy(true);
    setFeedback('');
    try {
      const result = folderEditor.mode === 'rename'
        ? await window.electronAPI.renameAccountFolder(folderEditor.id, name)
        : await window.electronAPI.createAccountFolder(name);
      if (!result?.success) throw new Error(result?.error || '收藏夹操作失败，请重试');
      setFolderEditor(null);
      await accountLibrary.refresh('favorite', true);
    } catch (error) {
      setFeedback(error.message || '收藏夹操作失败，请重试');
    } finally {
      setFolderBusy(false);
    }
  };

  const deleteCurrentFolder = async folder => {
    if (!folder || folderBusy || !window.electronAPI?.deleteAccountFolders) return;
    if (window.confirm && !window.confirm(t('确定删除收藏夹「{0}」吗？', [folder.name]))) return;
    setFolderBusy(true);
    setFeedback('');
    try {
      const result = await window.electronAPI.deleteAccountFolders([folder.id]);
      if (!result?.success) throw new Error(result?.error || '删除收藏夹失败，请重试');
      setChosenFolder('');
      setFolderEditor(null);
      await accountLibrary.refresh('favorite', true);
    } catch (error) {
      setFeedback(error.message || '删除收藏夹失败，请重试');
    } finally {
      setFolderBusy(false);
    }
  };

  const loadSeasons = async (menuId, seriesId, force = false, meta = null) => {
    if (!active || !seriesId || typeof window.electronAPI?.findSeriesSeasons !== 'function') return;
    setSeasonReserveError('');
    const cached = !force ? seasonsCache.current.get(seriesId) : null;
    if (cached && cached.expiresAt > Date.now()) {
      seasonRequest.current = { menuId, seriesId, pending: false };
      setSeasonPanel({ menuId, seriesId, results: cached.results, currentStatus: cached.currentStatus || '' });
      return;
    }
    const previous = seasonRequest.current;
    if (!force && previous?.menuId === menuId && previous?.seriesId === seriesId && previous.pending) return;
    const pendingReq = { menuId, seriesId, pending: true };
    seasonRequest.current = pendingReq;
    setSeasonPanel({ menuId, seriesId, loading: true });
    try {
      const lookupOptions = meta ? {
        title: meta.title || '',
        upcoming: meta.upcoming === true,
        reservationId: meta.reservationId || '',
        suspectedDelisted: meta.suspectedDelisted === true,
      } : undefined;
      const result = lookupOptions
        ? await window.electronAPI.findSeriesSeasons(seriesId, lookupOptions)
        : await window.electronAPI.findSeriesSeasons(seriesId);
      if (seasonRequest.current !== pendingReq) return;
      if (result?.official !== true || result.partial || !Array.isArray(result.results)) throw new Error();
      const currentStatus = typeof result.currentStatus === 'string' ? result.currentStatus : '';
      seasonsCache.current.set(seriesId, { results: result.results, currentStatus, expiresAt: Date.now() + OFFICIAL_SEASONS_TTL });
      if (currentStatus === 'suspected_delisted') {
        setConfirmedDelisted(prev => {
          if (prev.has(seriesId)) return prev;
          const next = new Set(prev);
          next.add(seriesId);
          return next;
        });
      }
      setSeasonPanel({ menuId, seriesId, results: result.results, currentStatus });
    } catch {
      if (seasonRequest.current === pendingReq) setSeasonPanel({ menuId, seriesId, error: true });
    } finally {
      pendingReq.pending = false;
    }
  };

  const changeSeasonReservation = async (season, value) => {
    if (!signedIn || reservingSeasonId || !accountLibrary?.change) return;
    setReservingSeasonId(season.series_id);
    setSeasonReserveError('');
    try {
      const result = await accountLibrary.change({
        kind: 'reservation',
        value,
        item: { id: season.series_id, title: season.series_title, reservationId: season.reservationId, reservationSeries: true },
      });
      if (!result?.success && !result?.cancelled) {
        setSeasonReserveError(result?.error || '红果账号操作失败，请稍后重试');
      }
    } finally {
      setReservingSeasonId('');
    }
  };

  const renderRow = (item, { key = item.id, scopeKey = 'row', label, info, infoNote = '', suspectedDelisted = false, upcoming = false, canPlay = true, actions }) => {
    const title = item.title || t('剧集信息暂未加载');
    const seriesId = String(item.id || '');
    const hasPlay = canPlay && !!seriesId;
    const officialSeasons = typeof window.electronAPI?.findSeriesSeasons === 'function'
      && OFFICIAL_SERIES_ID_RE.test(seriesId);
    const seasonMenuId = `release-seasons-${scopeKey}-${String(key).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    const seasons = seasonPanel?.menuId === seasonMenuId ? seasonPanel : null;
    const cachedSeasonStatus = seriesId ? seasonsCache.current.get(seriesId)?.currentStatus : '';
    const isDelisted = suspectedDelisted === true || confirmedDelisted.has(seriesId) || cachedSeasonStatus === 'suspected_delisted';
    const delistedTooltip = t('已超原定上线时间且官方暂无新排期，疑似官方下架，后续上线可能性较低');
    const fullInfoText = typeof info === 'string' && infoNote ? `${info}（${infoNote}）` : (typeof info === 'string' ? info : '');
    const seasonLookupMeta = {
      title: item.title || '',
      upcoming: upcoming === true,
      reservationId: item.reservationId || '',
      suspectedDelisted: isDelisted,
    };
    const progress = localView && item.id ? progressById.get(String(item.id)) : null;
    const progressBadge = progress?.completed
      ? <small className="release-badge release-badge-done">{t('已看完')}</small>
      : progress?.vid_index > 0
        ? <small className="release-badge">{t('看到第 {0} 集', [progress.vid_index])}</small>
        : null;
    const isCloudLabel = label === '云端';
    const sourceBadge = label ? (
      <small
        className={`release-source ${isCloudLabel ? 'release-source-cloud' : 'release-source-local'}`}
        title={t(label)}
        aria-label={t(label)}
      >
        {isCloudLabel ? <Cloud size={12} /> : <HardDrive size={12} />}
      </small>
    ) : null;
    const openItemDetail = () => onOpenDetail?.({
      seriesId: item.id,
      episodeId: item.episodeId,
      title,
      cover: item.cover || '',
      vidIndex: progress?.vid_index || 0,
      completed: progress?.completed === true,
      info: fullInfoText,
      canPlay: hasPlay,
      onPlay: canPlay && onPlay ? () => onPlay({ seriesId: item.id, episodeId: item.episodeId }) : undefined,
    });
    const itemMain = <>
      <div className="release-poster" aria-hidden="true">
        <span>{t("暂无海报")}</span>
        {item.cover && <img key={item.cover} src={item.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={event => { event.currentTarget.style.display = 'none'; }} />}
        {isDelisted && (
          <span className="release-delisted-ribbon" title={delistedTooltip}>
            <AlertCircle size={11} />
            <span>{t('疑似已下架')}</span>
          </span>
        )}
      </div>
      <div className="release-title">
        <strong title={title}>{title}</strong>
        {(sourceBadge || progressBadge || info) && (
          <span className={`release-meta${progressBadge ? '' : ' release-meta-nowrap'}`}>
            {sourceBadge}
            {progressBadge}
            {info && (
              <span className="release-info" title={fullInfoText || undefined}>
                {info}
                {display === 'list' && infoNote && <span className="release-schedule-note">（{infoNote}）</span>}
              </span>
            )}
          </span>
        )}
        {display === 'cards' && infoNote && (
          <div className="release-schedule-note-line" title={fullInfoText || undefined}>（{infoNote}）</div>
        )}
        {isDelisted && (
          <div className="release-delisted-hint" title={delistedTooltip}>
            <AlertCircle size={12} />
            <span>{t(display === 'cards' ? '后续上线可能较低' : '疑似官方下架 · 后续上线可能较低')}</span>
          </div>
        )}
      </div>
    </>;
    const hasOtherSeasons = Boolean(seasons?.results?.some(season => season.series_id !== seriesId));
    const showDelistedAlert = seasons?.currentStatus === 'suspected_delisted';
    return <li key={key} className={`release-row${isDelisted ? ' is-suspected-delisted' : ''}`}>
      {onOpenDetail && item.id
        ? <button type="button" className="release-detail-trigger" aria-label={t('查看《{0}》详情', [title])} onClick={openItemDetail}>{itemMain}</button>
        : itemMain}
      <div className="release-row-actions">
        {actions}
        {(officialSeasons || hasPlay) && (
          <div className={`release-row-primary${officialSeasons && hasPlay ? ' has-pair' : ''}`}>
            {officialSeasons && (
              <button
                type="button"
                className="btn btn-sm btn-outline release-series-btn"
                popovertarget={seasonMenuId}
                disabled={!active || !!opening}
                onClick={() => void loadSeasons(seasonMenuId, seriesId, false, seasonLookupMeta)}
              >
                {t('系列剧')}
              </button>
            )}
            {hasPlay && (
              <button
                type="button"
                className="btn btn-sm btn-outline release-play-btn"
                disabled={!onPlay || !!opening || !active}
                aria-label={t(`播放《${title}》`)}
                onClick={() => onPlay?.({ seriesId: item.id, episodeId: item.episodeId })}
              >
                <Play size={12} />
                {t(opening === item.id ? '打开中…' : '播放')}
              </button>
            )}
          </div>
        )}
        {officialSeasons && (
          <section className="desktop-popover history-seasons-menu release-seasons-menu" id={seasonMenuId} popover="auto" role="dialog" aria-label={t('系列剧')}>
            {seasons?.loading && <p role="status">{t('正在读取官方系列剧…')}</p>}
            {seasons?.error && <>
              <p role="status">{t('系列剧查询失败。')}</p>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => void loadSeasons(seasonMenuId, seriesId, true, seasonLookupMeta)}>{t('重新查找')}</button>
            </>}
            {showDelistedAlert && (
              <div className="release-season-delisted-alert" role="status">
                <div className="release-season-delisted-title">
                  <AlertCircle size={14} />
                  <span>{t('当前预约季疑似官方已下架')}</span>
                </div>
                <p className="release-season-delisted-desc">
                  {t(hasOtherSeasons
                    ? '官方系列中已未收录该季，后续上线可能性较低；以下为同系列可播剧集：'
                    : '官方系列中已未收录该季，后续上线可能性较低，且暂未找到其他可播季。')}
                </p>
              </div>
            )}
            {seasons?.results && (hasOtherSeasons
              ? <div className="history-seasons-list">{seasons.results.map(season => {
                const selected = season.series_id === seriesId;
                if (season.playable === false) {
                  const canReserve = season.upcoming && !!season.reservationId;
                  const reserved = canReserve && signedIn && seasonReservations?.items?.some(entry => !entry.online && (
                    entry.id === season.series_id || entry.reservationId === season.reservationId || entry.reservationId === season.series_id
                  ));
                  const action = !signedIn ? '登录后可预约' : reservingSeasonId === season.series_id ? '处理中…' : reserved ? '取消预约' : '预约';
                  return <div key={season.series_id} className="player-season-unavailable" aria-current={selected ? 'true' : undefined}>
                    <div className="player-season-copy">
                      <span className="player-season-name">
                        {season.series_title}
                        <small>{t(season.upcoming ? '待上线' : '暂不可播放')}{reserved && <> · <span className="player-season-reserved">{t('已预约')}</span></>}</small>
                      </span>
                    </div>
                    {canReserve && <button type="button" className={`btn btn-sm player-season-reservation ${reserved ? 'btn-outline' : 'btn-primary'}`}
                      disabled={!signedIn || !!reservingSeasonId} onClick={() => void changeSeasonReservation(season, !reserved)}>{t(action)}</button>}
                  </div>;
                }
                return <button
                  type="button"
                  key={season.series_id}
                  className="btn btn-outline"
                  aria-current={selected ? 'true' : undefined}
                  disabled={!onPlay || !!opening || !active}
                  onClick={event => {
                    event.currentTarget.closest('.release-seasons-menu')?.hidePopover?.();
                    onPlay?.({ seriesId: season.series_id });
                  }}
                >
                  {season.series_title}
                </button>;
              })}</div>
              : !showDelistedAlert && <p role="status">{t('暂未找到其他季。')}</p>)}
            {hasUpcomingSeason && signedIn && pendingReservationsList?.error && !seasonReservations?.loaded && (
              <p role="status">{t('预约状态暂时无法读取。')} <button type="button" className="btn btn-outline btn-sm"
                onClick={() => accountLibrary?.refresh?.('pendingReservations')}>{t('重新读取')}</button></p>
            )}
            {seasonReserveError && <p className="history-season-error" role="alert">{t(seasonReserveError)}</p>}
          </section>
        )}
      </div>
    </li>;
  };

  const localRow = item => {
    const useCloud = signedIn && !item.favorite;
    const saved = useCloud ? cloudIds.has(item.id) : item.favorite;
    return renderRow(item, {
      scopeKey: 'local',
      label: item.favorite ? '本机' : '',
      info: t(item.date ? `首次公开 ${item.date}` : '暂无首次公开时间'),
      actions: <>
        <button type="button" className="btn btn-sm btn-outline" aria-pressed={saved}
          disabled={!ready || (signedIn && (cloud.busy || (useCloud && !cloud.loaded)))}
          onClick={() => useCloud ? change('favorite', item, !saved) : setLibrary(saveLocalSeries({ ...item, favorite: !saved }))}>
          {t(useCloud ? (saved ? '已收藏到云端' : '收藏到云端') : (saved ? '取消本机收藏' : '收藏到本机'))}
        </button>
        {signedIn && item.favorite && <button type="button" className="btn btn-sm btn-outline" disabled={cloud.busy} onClick={() => change('favorite', item, true, true)}>{t('移到账号收藏')}</button>}
        <button type="button" className="btn btn-sm btn-outline" aria-label={t(`移除《${item.title}》`)} disabled={signedIn && cloud.busy}
          title={t("仅移除本机收藏与日历记录，不删除视频文件")} onClick={() => setLibrary(removeLocalSeries(item.id))}>{t("移除")}</button>
      </>,
    });
  };

  const cloudRow = item => {
    const completedReservation = kind === 'reservation' && item.online;
    const upcoming = kind === 'upcoming';
    const isReservation = kind === 'reservation' || upcoming;
    const reserved = kind === 'reservation' || pending.has(item.reservationId);
    const local = localById.get(item.id);
    const history = item.id ? progressById.get(String(item.id)) : null;
    const catalog = item.id ? catalogMeta.get(String(item.id)) : null;
    const action = completedReservation ? '移除预约记录'
      : isReservation ? (reserved ? '取消预约' : '预约')
        : kind === 'like' ? '取消本集点赞' : '取消云端收藏';
    const actionId = item.reservationId || (completedReservation ? item.id : '');
    const currentFolderId = String(item.folderIds?.[0] || item.folderId || '');
    return renderRow({
      ...item,
      title: item.title || local?.title || history?.series_title || catalog?.title || '',
      cover: item.cover || local?.cover || history?.cover || catalog?.cover || '',
    }, {
      key: item.reservationId || item.episodeId || item.id,
      scopeKey: `cloud-${kind}`,
      label: upcoming ? '' : '云端',
      info: isReservation ? t(completedReservation ? '已上线' : item.scheduled || '待上线')
        : kind === 'like' && item.episodeIndex > 0 ? t(`第 ${item.episodeIndex} 集`)
          : kind === 'favorite' && (item.folderNames?.length || item.folderName)
            ? `${t('收藏夹')} · ${(item.folderNames?.length ? item.folderNames : [item.folderName]).join(' / ')}` : null,
      infoNote: isReservation && !completedReservation && item.scheduleNote ? t(item.scheduleNote) : '',
      suspectedDelisted: isReservation && !completedReservation && item.suspectedDelisted === true,
      upcoming: isReservation && !completedReservation,
      canPlay: !isReservation || completedReservation,
      actions: <>
        {kind === 'favorite' && folderCatalog.length > 0 && (
          <select className="release-folder-select" aria-label={t('移至收藏夹')} title={t('移至收藏夹')}
            value={folderCatalog.some(folder => folder.id === currentFolderId) ? currentFolderId : ''}
            disabled={cloud.busy}
            onChange={event => void moveFavoriteFolder(item, event.target.value)}>
            <option value="">{t('未分组')}</option>
            {folderCatalog.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </select>
        )}
        <button type="button" className="btn btn-sm btn-outline"
          disabled={isReservation ? !actionId || !reservations.loaded || reservations.busy : cloud.busy}
          onClick={() => change(isReservation ? 'reservation' : kind, item, isReservation && !reserved)}>{t(action)}</button>
      </>,
    });
  };

  const showCloudList = signedIn && (favoritesOnly || !localView);
  const showLocalList = localView && (!favoritesOnly || !signedIn || favoritesCount > 0);
  const cloudError = cloud.error || (view === 'upcoming' ? reservations.error : '');
  const favoriteFolders = useMemo(() => {
    if (!favoritesOnly) return [];
    const folders = [...folderCatalog];
    const known = new Set(folders.map(folder => folder.name));
    for (const item of cloud.items) {
      for (const name of (item.folderNames?.length ? item.folderNames : (item.folderName ? [item.folderName] : []))) {
        if (!known.has(name)) {
          known.add(name);
          folders.push({ id: `name:${name}`, name });
        }
      }
    }
    return folders;
  }, [favoritesOnly, folderCatalog, cloud.items]);
  const hasUngroupedFavorites = favoritesOnly && favoriteFolders.length > 0 && cloud.items.some(item => !(item.folderNames?.length || item.folderName));
  const selectedFolder = favoriteFolders.find(folder => folder.id === chosenFolder);
  const activeFolder = chosenFolder === UNGROUPED_FOLDER && hasUngroupedFavorites
    ? UNGROUPED_FOLDER : selectedFolder?.id || '';
  const loadFolder = folder => {
    setChosenFolder(folder.id);
    if (folder.loaded === false) void accountLibrary.refresh('favorite', true, folder.id);
  };
  const cloudItems = view === 'reservation'
    ? (reservationOnline ? releasedReservations : pendingReservations)
    : favoritesOnly
      ? cloud.items.filter(item => {
        if (!matchesCompletion(item)) return false;
        if (activeFolder === UNGROUPED_FOLDER) return !(item.folderNames?.length || item.folderName);
        if (selectedFolder) {
          if (item.folderIds?.length) return item.folderIds.includes(activeFolder);
          if (item.folderId) return item.folderId === activeFolder;
          return item.folderNames?.length ? item.folderNames.includes(selectedFolder.name) : item.folderName === selectedFolder.name;
        }
        return true;
      })
      : cloud.items;
  const manageableSelectedFolder = selectedFolder && !String(selectedFolder.id).startsWith('name:') ? selectedFolder : null;
  const showReservationTabs = view === 'reservation' || (viewOverride === 'reservation' && view === 'upcoming');
  const reservationTabsEl = showReservationTabs && (
    <div className="account-history-views release-reservation-views" role="group" aria-label={t('预约状态')}>
      {[['online', '已上线', releasedReservations.length], ['pending', '待上线', pendingReservations.length], ...(viewOverride === 'reservation' ? [['upcoming', '预约新剧', null]] : [])].map(([tabId, label, count]) =>
        <button type="button" key={label} aria-pressed={(view === 'upcoming' ? 'upcoming' : reservationOnline ? 'online' : 'pending') === tabId} onClick={() => setReservationTab(tabId)}>
          {t(label)}{count !== null && reservations.loaded && <span className="release-reservation-count"> · {t(count)}</span>}
        </button>)}
    </div>
  );
  const folderTabsEl = showCloudList && favoritesOnly && favoriteFolders.length > 0 && (
    <div className="account-history-views release-reservation-views" role="group" aria-label={t('按收藏夹筛选')}>
      <button type="button" aria-pressed={!activeFolder} onClick={() => setChosenFolder('')}>{t('全部收藏夹')}</button>
      {favoriteFolders.map(folder => <button type="button" key={folder.id} aria-pressed={activeFolder === folder.id}
        onClick={() => loadFolder(folder)}>{folder.name}{folder.loaded === false && t('（待加载）')}</button>)}
      {hasUngroupedFavorites && <button type="button" aria-pressed={activeFolder === UNGROUPED_FOLDER} onClick={() => setChosenFolder(UNGROUPED_FOLDER)}>{t('未分组')}</button>}
    </div>
  );
  const folderActionsEl = showCloudList && canManageFolders && (
    <div className="release-folder-actions">
      <button type="button" className="btn btn-sm btn-outline" disabled={folderBusy || cloud.busy}
        onClick={() => setFolderEditor({ mode: 'create', name: '' })}>{t('新建收藏夹')}</button>
      {manageableSelectedFolder && <>
        <button type="button" className="btn btn-sm btn-outline" disabled={folderBusy || cloud.busy}
          onClick={() => setFolderEditor({ mode: 'rename', id: manageableSelectedFolder.id, name: manageableSelectedFolder.name })}>{t('重命名收藏夹')}</button>
        <button type="button" className="btn btn-sm btn-outline release-folder-delete" disabled={folderBusy || cloud.busy}
          onClick={() => void deleteCurrentFolder(manageableSelectedFolder)}>{t('删除收藏夹')}</button>
      </>}
    </div>
  );
  const cloudEmpty = view === 'reservation' ? (reservationOnline ? '暂无已上线的预约' : '暂无待上线的预约')
    : view === 'upcoming' ? '暂无可预约的新剧'
      : favoritesOnly && completionFilter !== 'all' ? (completionFilter === 'completed' ? '暂无已看完的收藏' : '暂无未看完的收藏')
        : '暂无云端记录';

  const hasEmbeddedSubRow = embedded && Boolean(reservationTabsEl || localView || folderTabsEl || (view === 'recent' && dated.length > 0));
  const listContent = <>
    {(feedback || cloudError || accountLibrary?.statusError) && <p className="release-error" role="alert">{t(feedback || cloudError || accountLibrary.statusError)}</p>}
    {showCloudList && <section className="release-undated">
      {!embedded && favoritesOnly && <div className="release-favorites-head">
        <h3>{t('云端收藏')}</h3>
        {folderActionsEl}
      </div>}
      {embedded && favoritesOnly && showLocalList && <h3 className="release-cloud-heading">{t('云端收藏')}</h3>}
      {favoritesOnly && folderEditor && <form className="official-folder-editor" onSubmit={submitFolderEditor}>
        <input className="input-field" type="text" maxLength={20} value={folderEditor.name} disabled={folderBusy}
          aria-label={t(folderEditor.mode === 'rename' ? '新收藏夹名称' : '收藏夹名称')}
          placeholder={t(folderEditor.mode === 'rename' ? '输入新名称（最多 20 字）' : '输入收藏夹名称（最多 20 字）')}
          onChange={event => setFolderEditor(prev => prev ? { ...prev, name: event.target.value } : null)} />
        <button type="submit" className="btn btn-sm btn-primary" disabled={folderBusy || !folderEditor.name.trim()}>
          {t(folderBusy ? '保存中…' : '保存')}
        </button>
        <button type="button" className="btn btn-sm btn-outline" disabled={folderBusy} onClick={() => setFolderEditor(null)}>{t('取消')}</button>
      </form>}
      {!embedded && folderTabsEl}
      {!embedded && reservationTabsEl}
      {!cloud.loaded && !cloud.error && <p role="status">{t('正在同步云端记录…')}</p>}
      {selectedFolder?.loaded === false && (cloud.loadingFolder === activeFolder
        ? <p role="status">{t('正在读取收藏夹…')}</p>
        : <div className="release-error" role="status"><p>{t(cloudItems.length ? '该收藏夹仅读取了部分内容' : '该收藏夹暂未读取完整，请点击重试。')}</p>
          <button type="button" className="btn btn-sm" disabled={cloud.busy} onClick={() => loadFolder(selectedFolder)}>{t('重新读取该收藏夹')}</button>
        </div>)}
      {cloud.loaded && !cloudItems.length && selectedFolder?.loaded !== false && <p>{t(!activeFolder && favoriteFolders.some(folder => folder.loaded === false)
        ? '红果云端收藏未读取完整，请稍后重试' : cloudEmpty)}</p>}
      {!!cloudItems.length && <ul className="release-items">{cloudItems.map(cloudRow)}</ul>}
    </section>}
    {showLocalList && <>
      {signedIn && favoritesOnly && <h3 className="release-library-heading">{t('本机收藏')}</h3>}
      {!library.error && !filtered.length && <div className="release-empty"><h3>{t(completionFilter !== 'all' ? (completionFilter === 'completed' ? '还没有已看完的剧集' : '还没有未看完的剧集') : favoritesOnly ? '还没有本机收藏' : '还没有可展示的剧集')}</h3><p>{t(completionFilter !== 'all' ? '可切换“全部”查看所有记录。' : favoritesOnly ? '在剧集详情点「收藏到本机」。' : '打开剧集的「公开剧评」可记录首次公开日期。')}</p></div>}
      {days.map(day => <section className="release-day" key={day} aria-label={t(`${day} 首次公开`)}><h3><span>{t(Number(day.slice(8)))}</span><small>{t(Number(day.slice(5, 7)))}{t(" 月")}</small></h3><ul className="release-items">{monthItems.filter(item => item.date === day).map(localRow)}</ul></section>)}
      {undated.length > 0 && <section className="release-undated"><h3>{t("公开日期待提供 ")}<span>{t(undated.length)}{t(" 部")}</span></h3><ul className="release-items">{undated.map(localRow)}</ul></section>}
    </>}
  </>;

  return <section className={`release-calendar${embedded ? ' release-calendar-embedded' : ''}`} data-view={display}>
    {!embedded && <header className="duplicate-page-title"><h2>{t("收藏与上新")}</h2></header>}
    {localView && library.error && <div className="release-error" role="alert"><p>{t(library.error)}</p><button type="button" className="btn btn-sm" onClick={() => setLibrary(readLocalLibrary())}>{t("重新读取")}</button></div>}
    <div className={`release-toolbar${embedded && topTabs ? ' library-unified-deck' : ''}`}>
      {embedded && topTabs ? <>
        <div className="library-deck-head">
          {topTabs}
          <div className="library-deck-head-right">
            {folderActionsEl}
            <div className="account-history-views" role="group" aria-label={t("显示方式")}>
              {DISPLAY_MODES.map(([mode, label]) => <button type="button" key={mode} aria-pressed={display === mode} onClick={() => {
                setDisplay(mode);
                try { window.localStorage.setItem(DISPLAY_KEY, mode); } catch {}
              }}>{t(label)}</button>)}
            </div>
            {signedIn && <button type="button" className="btn btn-sm btn-outline" disabled={cloud.busy || (view === 'upcoming' && reservations.busy)} onClick={() => {
              void accountLibrary.refresh(kind);
              if (view === 'upcoming') void accountLibrary.refresh('reservation');
            }}>{t('刷新云端')}</button>}
          </div>
        </div>
        {hasEmbeddedSubRow && <div className="library-deck-sub">
          <div className="library-deck-sub-left">
            {reservationTabsEl}
            {localView && <div className="account-history-views" role="group" aria-label={t("按完播筛选")}>
              {COMPLETION_FILTERS.map(([id, label]) => <button type="button" key={id} aria-pressed={completionFilter === id} onClick={() => setCompletionFilter(id)}>{t(label)}</button>)}
            </div>}
            {localView && months.length > 0 && <label className="release-month">{t("月份")}<select value={month} onChange={event => setChosenMonth(event.target.value)}>{months.map(value => <option key={value} value={value}>{t(value.slice(0, 4))}{t(" 年 ")}{t(Number(value.slice(5)))}{t(" 月")}</option>)}</select></label>}
            {folderTabsEl}
          </div>
          {view === 'recent' && dated.length > 0 && <small className="release-coverage release-coverage-inline">{t("北京时间 · 已浏览剧集")}</small>}
        </div>}
      </> : <>
        <div className="release-toolbar-main">
          <div className="release-toolbar-left">
            {!viewOverride && <div className="release-filter" role="group" aria-label={t("日历范围")}>
              {VIEWS.slice(0, signedIn ? VIEWS.length : 2).map(([id, label]) => <button type="button" key={id}
                aria-pressed={view === id} onClick={() => {
                  if (id === 'upcoming') setReservationTab('upcoming');
                  else if (id === 'reservation' && reservationTab === 'upcoming') setReservationTab('online');
                  setChosenView(id);
                }}>{t(!signedIn && id === 'favorites' ? '本机收藏' : label)}{!signedIn && id === 'favorites' && ` ${favoritesCount}`}</button>)}
            </div>}
            {embedded && reservationTabsEl}
            {localView && <div className="account-history-views" role="group" aria-label={t("按完播筛选")}>
              {COMPLETION_FILTERS.map(([id, label]) => <button type="button" key={id} aria-pressed={completionFilter === id} onClick={() => setCompletionFilter(id)}>{t(label)}</button>)}
            </div>}
            {localView && months.length > 0 && <label className="release-month">{t("月份")}<select value={month} onChange={event => setChosenMonth(event.target.value)}>{months.map(value => <option key={value} value={value}>{t(value.slice(0, 4))}{t(" 年 ")}{t(Number(value.slice(5)))}{t(" 月")}</option>)}</select></label>}
          </div>
          <div className="release-toolbar-right">
            {embedded && folderActionsEl}
            <div className="account-history-views" role="group" aria-label={t("显示方式")}>
              {DISPLAY_MODES.map(([mode, label]) => <button type="button" key={mode} aria-pressed={display === mode} onClick={() => {
                setDisplay(mode);
                try { window.localStorage.setItem(DISPLAY_KEY, mode); } catch {}
              }}>{t(label)}</button>)}
            </div>
            {signedIn && <button type="button" className="btn btn-sm btn-outline" disabled={cloud.busy || (view === 'upcoming' && reservations.busy)} onClick={() => {
              void accountLibrary.refresh(kind);
              if (view === 'upcoming') void accountLibrary.refresh('reservation');
            }}>{t('刷新云端')}</button>}
          </div>
        </div>
        {embedded && folderTabsEl && <div className="release-toolbar-sub">{folderTabsEl}</div>}
        {view === 'recent' && dated.length > 0 && <small className="release-coverage">{t("北京时间 · 已浏览剧集")}</small>}
      </>}
    </div>
    {embedded ? <div className="release-calendar-body">{listContent}</div> : listContent}
  </section>;
}
