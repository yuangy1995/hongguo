import React, { useEffect, useRef, useState } from 'react';
import * as i18n from '../i18n';
import './SeasonSwitcher.css';

const { t, useLanguage } = i18n;
const translateSeasonLabel = text => (typeof i18n.translateSeasonLabel === 'function' ? i18n.translateSeasonLabel(text) : String(text ?? ''));

const SUPPORTS_SEASON_RE = /^(?:\d{6,30}|xifan:[a-zA-Z0-9_-]+:[a-zA-Z0-9_-]+|hema:\d+)$/;

export default function SeasonSwitcher({ seriesId, active = true, switchingId = '', busy = false, onSelectSeason }) {
  useLanguage();
  const sid = String(seriesId || '');
  const lookup = window.electronAPI?.findSeriesSeasons;
  const cache = useRef(null);
  const [state, setState] = useState(null);

  useEffect(() => {
    if (!active || !SUPPORTS_SEASON_RE.test(sid) || !lookup) return;
    const cached = cache.current;
    if (cached && Date.now() - cached.time < 10 * 60 * 1000 && cached.items.some(item => String(item.series_id) === sid)) {
      setState({ seriesId: sid, items: cached.items });
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const local = await lookup(sid, { localOnly: true });
        if (cancelled || local?.unsupported) return;
        const known = local?.results || [];
        setState({ seriesId: sid, items: known, loading: true });
        const remote = await lookup(sid);
        if (cancelled) return;
        // 主进程已合并本地候选，红果官方顺序、未上线状态和无季号条目均需保留。
        const incomplete = remote?.partial || remote?.unavailable;
        const items = incomplete && !remote?.results?.length ? known : remote?.results || [];
        if (!incomplete && items.length > 1) cache.current = { items, time: Date.now() };
        setState({ seriesId: sid, items });
      } catch {
        if (!cancelled) setState(prev => prev?.seriesId === sid ? { ...prev, loading: false } : prev);
      }
    })();
    return () => { cancelled = true; };
  }, [active, sid, lookup]);

  if (!active || !lookup || state?.seriesId !== sid || state.items.length <= 1) return null;

  return (
    <section className="season-switcher" aria-label={t("同系列多季切换")}>
      <div className="season-switcher-header">
        <span className="season-switcher-title">{t("多季切换")}</span>
        <span className="season-switcher-count">{t("共 {0} 季，点击直接切换下载", [state.items.length])}</span>
        {state.loading && <span className="season-switcher-loading">{t("补充查找中…")}</span>}
      </div>
      <div className="season-switcher-list">
        {state.items.map(item => {
          const itemId = String(item.series_id);
          const isCurrent = itemId === sid;
          const unavailable = item.playable === false || item.upcoming;
          return (
            <button
              key={itemId}
              type="button"
              className={`btn-chip season-pill ${isCurrent ? 'active' : ''}`}
              aria-current={isCurrent ? 'true' : undefined}
              disabled={isCurrent || unavailable || !!switchingId || busy}
              title={item.series_title}
              onClick={() => onSelectSeason(item)}
            >
              <span>{(item.season_label ? translateSeasonLabel(item.season_label) : '') || (item.season ? t("第 {0} 季", [item.season]) : item.series_title)}</span>
              {unavailable && <span className="season-pill-state">{t(item.upcoming ? "待上线" : "暂不可播放")}</span>}
              {switchingId === itemId && <span className="season-pill-state" role="status">{t("切换中…")}</span>}
            </button>
          );
        })}
      </div>
    </section>
  );
}
