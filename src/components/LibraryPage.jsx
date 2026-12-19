import React, { useEffect, useState } from 'react';
import { t, useLanguage } from '../i18n';
import WatchHistory from './WatchHistory';
import ReleaseCalendar from './ReleaseCalendar';
import SeriesDetailModal from './SeriesDetailModal';
import './LibraryPage.css';

const SIGNED_IN_TABS = [
  ['history', '观看记录'],
  ['favorites', '收藏'],
  ['like', '点赞'],
  ['reservation', '预约'],
  ['recent', '已浏览'],
];

const SIGNED_OUT_TABS = [
  ['history', '观看记录'],
  ['favorites', '本机收藏'],
  ['recent', '已浏览'],
];

export default function LibraryPage({
  active = true,
  onNavigate,
  accountLibrary,
  onPlay,
  opening = '',
  requestedTab = null,
}) {
  useLanguage();
  const signedIn = accountLibrary?.signedIn === true;
  const tabs = signedIn ? SIGNED_IN_TABS : SIGNED_OUT_TABS;
  const [chosenTab, setChosenTab] = useState('history');
  const [visitedCalendar, setVisitedCalendar] = useState(false);
  const [detailTarget, setDetailTarget] = useState(null);

  const playSeriesFromModal = async ({ seriesId, vidIndex, episodeId, resume = false }) => {
    const payload = vidIndex > 0
      ? { seriesId, vidIndex }
      : episodeId ? { seriesId, episodeId } : { seriesId, resume: resume !== false };
    let result = await window.electronAPI.playSeries(payload);
    if (!result?.success && ['SERIES_NOT_FOUND', 'EPISODE_NOT_FOUND'].includes(result?.code) && window.electronAPI.searchResolve) {
      const resolved = await window.electronAPI.searchResolve(seriesId);
      if (!resolved?.success) throw new Error(resolved?.error || '加载剧集失败，请重试');
      result = await window.electronAPI.playSeries(payload);
    }
    if (!result?.success) throw new Error(result?.error || '打开播放失败，请重试');
  };

  useEffect(() => {
    if (!requestedTab?.id) return;
    setChosenTab(requestedTab.id);
    if (requestedTab.id !== 'history') setVisitedCalendar(true);
  }, [requestedTab?.ts, requestedTab?.id]);

  const tab = tabs.some(([id]) => id === chosenTab) ? chosenTab : 'history';
  const showHistory = tab === 'history';
  const selectTab = id => {
    setChosenTab(id);
    if (id !== 'history') setVisitedCalendar(true);
  };

  return (
    <section className="library-page" aria-labelledby="library-page-title">
      <header className="library-page-header">
        <h1 id="library-page-title">{t('追剧与记录')}</h1>
        <div className="library-page-tabs" role="tablist" aria-label={t('追剧与记录分类')}>
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-pressed={tab === id}
              onClick={() => selectTab(id)}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </header>
      <div hidden={!showHistory} className="library-page-panel">
        <WatchHistory active={active && showHistory} embedded onNavigate={onNavigate} accountLibrary={accountLibrary} onOpenDetail={setDetailTarget} />
      </div>
      {(visitedCalendar || !showHistory) && (
        <div hidden={showHistory} className="library-page-panel library-page-panel-scroll">
          <ReleaseCalendar
            active={active && !showHistory}
            embedded
            viewOverride={showHistory ? 'favorites' : tab}
            accountLibrary={accountLibrary}
            opening={opening}
            onPlay={onPlay}
            onOpenDetail={setDetailTarget}
          />
        </div>
      )}
      <SeriesDetailModal target={detailTarget} onClose={() => setDetailTarget(null)} onPlaySeries={playSeriesFromModal} />
    </section>
  );
}
