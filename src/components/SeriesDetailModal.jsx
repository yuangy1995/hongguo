import React, { useEffect, useState } from 'react';
import * as i18n from '../i18n';
import { Check, Film, Play, RefreshCw, X } from './icons';
import {
  formatRatingText,
  formatRatingCountText,
  formatHeatText,
  formatFavoriteText,
  formatPlayCountText,
  mergeSeriesMetrics,
} from './seriesMetrics.mjs';
import './SeriesDetailModal.css';

const { t, useLanguage } = i18n;
const tc = v => (typeof i18n.tc === 'function' ? i18n.tc(v) : v);
const fmtMetric = value => (typeof i18n.translateMetric === 'function' ? i18n.translateMetric(value) : t(value));

export default function SeriesDetailModal({ target, onClose, onPlaySeries }) {
  useLanguage();
  const seriesId = String(target?.seriesId || '');
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState(null);
  const [publicMeta, setPublicMeta] = useState(null);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!seriesId) return undefined;
    let cancelled = false;
    setLoading(true);
    setDetail(null);
    setPublicMeta(null);
    setError('');
    setPlaying(false);

    const resolveTask = window.electronAPI?.searchResolve
      ? window.electronAPI.searchResolve(seriesId, target?.contentType ? { contentType: target.contentType } : undefined)
        .then(res => (res?.success && res?.data ? res.data : null))
        .catch(() => null)
      : Promise.resolve(null);
    const publicTask = window.electronAPI?.getPublicDetails
      ? window.electronAPI.getPublicDetails(seriesId, target?.episodeId || undefined)
        .then(res => (res?.success ? res : null))
        .catch(() => null)
      : Promise.resolve(null);

    Promise.all([resolveTask, publicTask]).then(([resolved, pub]) => {
      if (cancelled) return;
      if (resolved) setDetail(resolved);
      if (pub) setPublicMeta(pub);
      if (!resolved && !pub) setError('暂时无法获取完整剧情详情，可稍后重试。');
      setLoading(false);
    });

    return () => { cancelled = true; };
  }, [seriesId, target?.contentType, target?.episodeId]);

  useEffect(() => {
    if (!seriesId) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [seriesId, onClose]);

  if (!target || !seriesId) return null;

  const title = detail?.series_title || target.title || t('剧集详情');
  const cover = detail?.cover || target.cover || '';
  const description = detail?.description || publicMeta?.description || '';
  const tags = Array.isArray(detail?.tags) ? detail.tags : [];
  const episodes = Array.isArray(detail?.episodes) ? detail.episodes : [];
  const total = detail?.total || episodes.length || target.total || 0;
  const playableEpisodes = episodes.filter(ep => !ep.locked);
  const canPlay = target.canPlay !== false && (!episodes.length || playableEpisodes.length > 0);
  const statusText = detail?.completion_status === 'completed' ? '已完结' : detail?.completion_status === 'ongoing' ? '更新中' : '';
  const progressText = target.completed
    ? t('已看完')
    : target.vidIndex > 0
      ? t('看到第 {0} 集', [target.vidIndex])
      : '';

  const handlePrimaryPlay = async () => {
    if (playing || !canPlay) return;
    setPlaying(true);
    setError('');
    try {
      if (typeof target.onPlay === 'function') {
        await target.onPlay();
      } else {
        await onPlaySeries?.({ seriesId, episodeId: target.episodeId, resume: true });
      }
      onClose?.();
    } catch (failure) {
      setError(failure?.message || '打开播放失败，请重试');
    } finally {
      setPlaying(false);
    }
  };

  const handleEpisodePlay = async (ep) => {
    if (playing || ep.locked) return;
    setPlaying(true);
    setError('');
    try {
      await onPlaySeries?.({ seriesId, vidIndex: ep.vid_index, episodeId: ep.vid });
      onClose?.();
    } catch (failure) {
      setError(failure?.message || '打开播放失败，请重试');
    } finally {
      setPlaying(false);
    }
  };

  return (
    <div className="series-detail-mask" onClick={onClose}>
      <div
        className="series-detail-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="series-detail-title"
        onClick={event => event.stopPropagation()}
      >
        <div className="series-detail-head">
          <div className="series-detail-head-title">
            <Film size={18} />
            <h2 id="series-detail-title">{tc(title)}</h2>
          </div>
          <button type="button" className="icon-btn" aria-label={t('关闭')} title={t('关闭')} onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="series-detail-body">
          <div className="series-detail-hero">
            <div className="series-detail-cover">
              {cover
                ? <img src={cover} alt="" referrerPolicy="no-referrer" onError={event => { event.currentTarget.style.display = 'none'; }} />
                : <Film size={28} />}
            </div>
            <div className="series-detail-meta">
              <div className="series-detail-badges">
                {total > 0 && <span>{t('共 {0} 集', [total])}</span>}
                {statusText && <span className="series-detail-status">{t(statusText)}</span>}
                {progressText && <span className="series-detail-progress">{progressText}</span>}
                {target.info && <span>{tc(target.info)}</span>}
              </div>
              {tags.length > 0 && (
                <div className="series-detail-tags">
                  {tags.slice(0, 6).map(tag => <span key={tag}>{fmtMetric(tag)}</span>)}
                </div>
              )}
              {(() => {
                const merged = mergeSeriesMetrics(detail || target, publicMeta || {});
                const rText = formatRatingText(merged.rating);
                const rcText = formatRatingCountText(merged.rating_count);
                const hText = formatHeatText(merged);
                const fText = formatFavoriteText(merged.favorite_count);
                const pText = formatPlayCountText(merged.play_count);
                if (!rText && !hText && !fText && !pText) return null;
                return (
                  <div className="series-metrics-bar">
                    {rText && (
                      <span className="series-metric-rating">
                        <strong>★ {fmtMetric(rText)}</strong>
                        {rcText && <small>{fmtMetric(rcText)}</small>}
                      </span>
                    )}
                    {hText && <span className="series-metric-item series-metric-heat">🔥 {fmtMetric(hText)}</span>}
                    {fText && <span className="series-metric-item">{fmtMetric(fText)}</span>}
                    {pText && <span className="series-metric-item">{fmtMetric(pText)}</span>}
                  </div>
                );
              })()}
              <div className="series-detail-actions">
                {canPlay && (
                  <button type="button" className="btn btn-primary" disabled={playing} onClick={() => void handlePrimaryPlay()}>
                    <Play size={15} />
                    {t(playing ? '打开中…' : target.vidIndex > 0 ? '继续观看' : '立即播放')}
                  </button>
                )}
                <button type="button" className="btn btn-outline" onClick={onClose}>{t('关闭')}</button>
              </div>
            </div>
          </div>

          {loading && (
            <p className="series-detail-loading" role="status">
              <RefreshCw size={14} className="spin" aria-hidden="true" />
              {t('正在加载剧情详情…')}
            </p>
          )}
          {error && <p className="series-detail-error" role="alert">{t(error)}</p>}

          <section className="series-detail-section">
            <h3>{t('剧情简介')}</h3>
            <p className="series-detail-desc">{tc(description) || (loading ? '' : t('暂无剧情简介'))}</p>
          </section>

          {episodes.length > 0 && (
            <section className="series-detail-section">
              <h3>{t('选集')}</h3>
              <div className="series-detail-eps">
                {episodes.map(ep => (
                  <button
                    key={ep.vid_index}
                    type="button"
                    className={`series-detail-ep${ep.vid_index === target.vidIndex ? ' is-current' : ''}${ep.status === 'completed' ? ' is-done' : ''}`}
                    disabled={ep.locked === true || playing}
                    title={ep.locked ? t('需在来源平台解锁') : tc(ep.title) || t('第 {0} 集', [ep.vid_index])}
                    onClick={() => void handleEpisodePlay(ep)}
                  >
                    <span>{ep.vid_index}</span>
                    {ep.status === 'completed' && <Check size={11} aria-hidden="true" />}
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
