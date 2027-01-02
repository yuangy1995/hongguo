import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as i18n from '../i18n';
import './SeasonSwitcher.css';

const { t, useLanguage } = i18n;
const tc = text => (typeof i18n.tc === 'function' ? i18n.tc(text) : text);
const translateSeasonLabel = text => (typeof i18n.translateSeasonLabel === 'function' ? i18n.translateSeasonLabel(text) : String(text ?? ''));

const SUPPORTS_SEASON_RE = /^(?:\d{6,30}|xifan:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+|hema:\d+)$/;

const seasonLabelOf = (item) => (item?.season_label ? tc(translateSeasonLabel(item.season_label)) : '')
  || (item?.season ? t("第 {0} 季", [item.season]) : tc(item?.series_title || ''));

export default function SeasonSwitcher({
  seriesId,
  active = true,
  switchingId = '',
  busy = false,
  hintText = '共 {0} 季，点击直接切换下载',
  variant = 'card',
  disableUpcoming = false,
  onSelectSeason,
  onBatchDownloadSeasons,
  onCancelBatchDownload,
  batchDownloading = false,
  batchStatusText = '',
}) {
  useLanguage();
  const sid = String(seriesId || '');
  const lookup = window.electronAPI?.findSeriesSeasons || window.electronAPI?.findSeriesSequels;
  const cache = useRef(null);
  const requestSeqRef = useRef(0);
  const [state, setState] = useState(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [rangeStart, setRangeStart] = useState(0);
  const [rangeEnd, setRangeEnd] = useState(0);

  useEffect(() => {
    const reqSeq = ++requestSeqRef.current;
    if (!active || !SUPPORTS_SEASON_RE.test(sid) || !lookup) {
      setState({ seriesId: sid, items: [], loading: false });
      return;
    }
    const cached = cache.current;
    if (cached && Date.now() - cached.time < 10 * 60 * 1000 && cached.items.some(item => String(item.series_id) === sid)) {
      setState({ seriesId: sid, items: cached.items, loading: false });
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const local = await lookup(sid, { localOnly: true });
        if (cancelled || requestSeqRef.current !== reqSeq || local?.unsupported) return;
        const known = local?.results || [];
        setState({ seriesId: sid, items: known, loading: true });
        const remote = await lookup(sid);
        if (cancelled || requestSeqRef.current !== reqSeq) return;
        // 主进程已合并本地候选，红果官方顺序、未上线状态和无季号条目均需保留。
        const incomplete = remote?.partial || remote?.unavailable;
        const items = incomplete && !remote?.results?.length ? known : remote?.results || [];
        if (!incomplete && items.length > 1 && items.some(item => String(item.series_id) === sid)) {
          cache.current = { items, time: Date.now() };
        }
        setState({ seriesId: sid, items, loading: false });
      } catch {
        if (!cancelled && requestSeqRef.current === reqSeq) {
          setState(prev => (prev?.seriesId === sid ? { ...prev, loading: false } : prev));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [active, sid, lookup]);

  const items = state?.seriesId === sid && Array.isArray(state.items) ? state.items : [];
  const downloadableItems = useMemo(
    () => items.filter(item => item && item.upcoming !== true && item.playable !== false),
    [items],
  );

  useEffect(() => {
    setBatchOpen(false);
    setSelectedIds(new Set());
    setRangeStart(0);
    setRangeEnd(0);
  }, [sid]);

  useEffect(() => {
    if (!downloadableItems.length) return;
    setRangeStart(prev => Math.max(0, Math.min(prev, downloadableItems.length - 1)));
    setRangeEnd(prev => {
      if (prev <= 0 || prev >= downloadableItems.length) return Math.max(0, downloadableItems.length - 1);
      return prev;
    });
  }, [downloadableItems.length]);

  if (!active || !lookup || state?.seriesId !== sid || items.length <= 1) return null;

  const isSection = variant === 'section';
  const isPopover = variant === 'popover';
  const canBatchDownload = !isPopover && typeof onBatchDownloadSeasons === 'function' && downloadableItems.length > 1;
  const openBatchPanel = () => {
    setBatchOpen(prev => {
      const next = !prev;
      if (next && selectedIds.size === 0 && downloadableItems.length > 0) {
        setRangeStart(0);
        setRangeEnd(downloadableItems.length - 1);
        setSelectedIds(new Set(downloadableItems.map(item => String(item.series_id))));
      }
      return next;
    });
  };
  const applySeasonRange = () => {
    if (!downloadableItems.length) return;
    const from = Math.max(0, Math.min(rangeStart, rangeEnd));
    const to = Math.min(downloadableItems.length - 1, Math.max(rangeStart, rangeEnd));
    const next = new Set();
    for (let i = from; i <= to; i += 1) {
      next.add(String(downloadableItems[i].series_id));
    }
    setSelectedIds(next);
  };
  const toggleSeasonPick = (itemId) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };
  const selectedSeasons = downloadableItems.filter(item => selectedIds.has(String(item.series_id)));

  return (
    <section
      className={`season-switcher ${isSection ? 'season-switcher-section' : ''} ${isPopover ? 'season-switcher-popover' : ''}`}
      aria-label={t("同系列多季切换")}
    >
      <div className="season-switcher-header">
        <span className="season-switcher-title">{t("多季切换")}</span>
        <span className="season-switcher-count">{t(hintText, [items.length])}</span>
        {state.loading && <span className="season-switcher-loading">{t("补充查找中…")}</span>}
        {canBatchDownload && (
          <button
            type="button"
            className={`btn-chip season-batch-toggle ${batchOpen ? 'btn-chip-primary' : ''}`}
            aria-expanded={batchOpen}
            disabled={!!switchingId || busy}
            onClick={openBatchPanel}
          >
            {t(batchOpen ? '收起按季批量下载' : '按季批量下载')}
          </button>
        )}
      </div>
      <div className="season-switcher-list">
        {items.map(item => {
          const itemId = String(item.series_id);
          const isCurrent = itemId === sid;
          const isUpcoming = item.upcoming === true;
          const unavailable = item.playable === false || isUpcoming;
          const isUpcomingDisabled = (disableUpcoming && isUpcoming) || unavailable;
          const label = seasonLabelOf(item);
          const displayTitle = tc(item.series_title);
          const tooltip = isUpcomingDisabled
            ? (item.schedule_text
              ? t('{0}（尚未上线 · {1}）', [displayTitle, item.schedule_text])
              : t('{0}（尚未上线，暂不可播放）', [displayTitle]))
            : displayTitle;
          return (
            <button
              key={itemId}
              type="button"
              className={`btn-chip season-pill ${isSection ? 'season-pill-btn' : ''} ${isPopover ? 'season-pill-popover' : ''} ${isCurrent ? 'active' : ''} ${isUpcomingDisabled ? 'is-upcoming-disabled' : ''}`}
              aria-current={isCurrent ? 'true' : undefined}
              aria-disabled={isUpcomingDisabled ? 'true' : undefined}
              disabled={isCurrent || isUpcomingDisabled || !!switchingId || busy || batchDownloading}
              title={tooltip}
              onClick={() => {
                if (isUpcomingDisabled) return;
                onSelectSeason?.(item);
              }}
            >
              <span>{label}</span>
              {isUpcoming && <span className="season-pill-upcoming">{t(item.preview_badge || '预告')}</span>}
              {!isUpcoming && unavailable && <span className="season-pill-state">{t("暂不可播放")}</span>}
              {switchingId === itemId && <span className="season-pill-state" role="status">{t("切换中…")}</span>}
            </button>
          );
        })}
      </div>
      {canBatchDownload && (batchOpen || batchDownloading) && (
        <div className="season-batch-panel" role="region" aria-label={t("按季批量下载")}>
          <div className="season-batch-range-row">
            <span className="season-batch-label">{t("季区间")}</span>
            <select
              className="input-field season-batch-select"
              aria-label={t("起始季")}
              value={rangeStart}
              disabled={batchDownloading}
              onChange={(event) => setRangeStart(Number(event.target.value))}
            >
              {downloadableItems.map((item, idx) => (
                <option key={`start:${item.series_id}`} value={idx}>{seasonLabelOf(item)}</option>
              ))}
            </select>
            <span className="season-batch-sep">—</span>
            <select
              className="input-field season-batch-select"
              aria-label={t("结束季")}
              value={rangeEnd}
              disabled={batchDownloading}
              onChange={(event) => setRangeEnd(Number(event.target.value))}
            >
              {downloadableItems.map((item, idx) => (
                <option key={`end:${item.series_id}`} value={idx}>{seasonLabelOf(item)}</option>
              ))}
            </select>
            <button type="button" className="btn-chip" disabled={batchDownloading} onClick={applySeasonRange}>{t("选中区间")}</button>
            <button
              type="button"
              className="btn-chip"
              disabled={batchDownloading}
              onClick={() => setSelectedIds(new Set(downloadableItems.map(item => String(item.series_id))))}
            >
              {t("全选可下载季")}
            </button>
            <button
              type="button"
              className="btn-chip"
              disabled={batchDownloading}
              onClick={() => setSelectedIds(new Set())}
            >
              {t("清空")}
            </button>
          </div>
          <div className="season-batch-checks">
            {items.map(item => {
              const itemId = String(item.series_id);
              const isUpcoming = item.upcoming === true || item.playable === false;
              const disabled = batchDownloading || isUpcoming;
              const checked = !isUpcoming && selectedIds.has(itemId);
              return (
                <label key={`pick:${itemId}`} className={`season-batch-check ${checked ? 'is-checked' : ''} ${isUpcoming ? 'is-upcoming' : ''}`} title={tc(item.series_title)}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggleSeasonPick(itemId)}
                  />
                  <span>{seasonLabelOf(item)}</span>
                  {isUpcoming && <em>{t(item.upcoming ? "未上线" : "暂不可播放")}</em>}
                </label>
              );
            })}
          </div>
          <div className="season-batch-footer">
            <span className="season-batch-summary">
              {batchStatusText || t("已选 {0} / {1} 季（将按当前清晰度把各季全部可下载集数加入队列）", [selectedSeasons.length, downloadableItems.length])}
            </span>
            <div className="season-batch-actions">
              {batchDownloading && typeof onCancelBatchDownload === 'function' && (
                <button type="button" className="btn btn-outline btn-sm" onClick={onCancelBatchDownload}>{t("停止加入")}</button>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={batchDownloading || selectedSeasons.length === 0}
                onClick={() => onBatchDownloadSeasons(selectedSeasons)}
              >
                {batchDownloading ? t("正在加入队列…") : t("下载所选 {0} 季全集", [selectedSeasons.length])}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
