import * as i18n from '../i18n';
import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, Check, Settings as SettingsIcon, PictureInPicture, Moon, Sun, Lock, Unlock } from './icons';

const { t, useLanguage } = i18n;
const tc = value => (typeof i18n.tc === 'function' ? i18n.tc(value) : value);
import './PlayerControls.css';
import { DEFAULT_SHORTCUTS, SHORTCUT_ACTIONS, formatShortcut, ignoresPlaybackShortcut, shortcutKey } from '../shortcuts';
import { VideoEnhancementControls } from './VideoEnhancement';
import { DanmakuSettings } from './CommentDanmaku';
import { formatClock, formatQualityMeta } from '../playerDisplay.mjs';
import { ONLINE_QUALITY_OPTIONS, onlineQualityLabel } from './qualityModel.mjs';
import { SLEEP_TIMER_OPTIONS, formatSleepTimerRemaining } from './sleepTimerModel.mjs';
import { normalizeSeriesSkipSettings, SERIES_SKIP_SECONDS_MAX } from './playerHelpers.mjs';
import SeasonSwitcher from './SeasonSwitcher';

const formatTime = seconds => {
  const value = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
};
const Icon = ({ children }) => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{t(children)}</svg>;
const PLAYBACK_RATES = Array.from({ length: 16 }, (_, index) => (index + 1) / 4);

function GroupSeek({ group, currentIndex, media, available, onGroupSeek }) {
  const drag = useRef(null);
  const [preview, setPreview] = useState(null);
  const items = group.playable;
  const position = Math.max(0, items.findIndex(ep => ep.vid_index === currentIndex));
  const value = preview ?? (position + (media.duration ? Math.min(1, media.time / media.duration) : 0));
  const index = Math.min(items.length - 1, Math.floor(value));
  const description = t('第 {0} 大集 · 原第 {1} 集 · {2}%', [group.number, items[index]?.vid_index, Math.round((value - index) * 100)]);
  const commit = raw => {
    const target = Math.min(items.length - 1, Math.floor(raw));
    if (items[target]) onGroupSeek(items[target], raw - target);
  };
  return <div className="player-group-track">
    <input className="player-controls-seek" type="range" aria-label={t('大集播放进度')} aria-valuetext={description}
      title={description} min="0" max={items.length} step="0.001" value={value} disabled={!available || !media.duration || !items.length}
      onPointerDown={event => { drag.current = event.pointerId; event.currentTarget.setPointerCapture(event.pointerId); }}
      onChange={event => {
        const raw = event.currentTarget.valueAsNumber;
        if (drag.current === null) commit(raw);
        else setPreview(raw);
      }}
      onPointerUp={event => {
        if (drag.current !== event.pointerId) return;
        drag.current = null;
        commit(event.currentTarget.valueAsNumber);
        setPreview(null);
      }}
      onLostPointerCapture={() => { drag.current = null; setPreview(null); }} />
    {items.length <= 80 && <div className="player-group-ticks" style={{ backgroundSize: (100 / items.length) + '% 100%' }} />}
    {preview !== null && <output>{description}</output>}
  </div>;
}

export default function PlayerControls({ danmaku, enhancement, shortcuts = DEFAULT_SHORTCUTS, onToggleFullscreen, videoRef, stageRef, source, available, floating = false, onToggleFloating, continuing = false, autoContinue = false, holdSpeedActive = false, rate, onRateChange, onSeek, onError, pictureMode = 'fit', onPictureModeChange, portrait = false, windowFill = false, onWindowFill, lightsOff = false, onToggleLightsOff, seriesId = '', seriesTitle = '', episodes = [], currentIndex, onEpisodeChange, onSelectSeason, switchingSeasonId = '', grouping, onGroupSeek, movieClip, cachedEpisodeIndexes, onEpisodeMenuOpen, onEpisodeDownload, onlineQuality = 'auto', supportsOnlineQuality = false, onQualityChange, onOpenSettings, episodesOpen = false, onOpenEpisodes, onControlsHiddenChange, immersive = false, seriesLocked = false, onToggleSeriesLock, sleepTimer = null, onSleepTimerChange, onScreenshot, seriesSkip = { intro: 0, outro: 0 }, onSeriesSkipChange, onSendDanmaku, windowOpacity = 1, onWindowOpacityChange, mousePassthrough = null, onToggleMousePassthrough, portraitFitted = false, onTogglePortraitFit }) {
  const languageKey = useLanguage();
  const controlsIdleMs = immersive ? 2500 : 1000;
  const [media, setMedia] = useState({ paused: true, ended: false, time: 0, duration: 0, muted: false, volume: 1 });
  const [fullscreen, setFullscreen] = useState(false);
  const [clock, setClock] = useState(() => formatClock());
  const [sleepNow, setSleepNow] = useState(() => Date.now());
  const [menuOpen, setMenuOpen] = useState(false);
  const [danmakuOpen, setDanmakuOpen] = useState(false);
  const [danmakuComposeOpen, setDanmakuComposeOpen] = useState(false);
  const [danmakuDraft, setDanmakuDraft] = useState('');
  const [danmakuSending, setDanmakuSending] = useState(false);
  const [danmakuFocused, setDanmakuFocused] = useState(false);
  const danmakuInputRef = useRef(null);
  const [skipDraft, setSkipDraft] = useState(() => ({
    intro: String(seriesSkip.intro),
    outro: String(seriesSkip.outro),
  }));
  const skipDraftRef = useRef(skipDraft);
  const [selectionPanel, setSelectionPanel] = useState(null);
  const selectionRef = useRef(null);
  const episodeButtonRef = useRef(null);
  const episodeClickTimer = useRef(null);
  const qualityButtonRef = useRef(null);
  const rateButtonRef = useRef(null);
  const rateSelectionRef = useRef(null);
  const [selectionHeight, setSelectionHeight] = useState(360);
  const prevSeriesIdRef = useRef(String(seriesId || ''));
  const danmakuPanelRef = useRef(null);
  const danmakuButtonRef = useRef(null);
  const [danmakuHeight, setDanmakuHeight] = useState(300);
  const [menuHeight, setMenuHeight] = useState(240);
  const [controlsHidden, setControlsHidden] = useState(false);
  const explicitPlayKeyAtRef = useRef(-Infinity);
  const effectiveControlsHidden = holdSpeedActive || controlsHidden;
  useEffect(() => { onControlsHiddenChange?.(effectiveControlsHidden); }, [effectiveControlsHidden, onControlsHiddenChange]);
  const controlsRef = useRef(null);
  const menuRef = useRef(null);
  const menuButtonRef = useRef(null);
  const navigationKeysRef = useRef(new Set());
  const pointerRef = useRef(null);
  const idleDeadlineRef = useRef(0);
  const expanded = fullscreen || windowFill;
  const nextEpisode = grouping ? grouping.next : episodes.find(episode => episode.vid_index > currentIndex && !episode.locked);

  useEffect(() => {
    const next = { intro: String(seriesSkip.intro), outro: String(seriesSkip.outro) };
    skipDraftRef.current = next;
    setSkipDraft(next);
  }, [seriesSkip.intro, seriesSkip.outro]);

  const changeSkipDraft = (key, value) => setSkipDraft(previous => {
    const next = { ...previous, [key]: value };
    skipDraftRef.current = next;
    return next;
  });

  const commitSkipDraft = key => {
    const value = skipDraftRef.current[key];
    const normalized = normalizeSeriesSkipSettings({ ...skipDraftRef.current, [key]: value })[key];
    const text = String(normalized);
    skipDraftRef.current = { ...skipDraftRef.current, [key]: text };
    setSkipDraft(skipDraftRef.current);
    if (Number(seriesSkip[key]) !== normalized) onSeriesSkipChange?.({ ...seriesSkip, [key]: normalized });
  };

  const skipInputKeyDown = key => event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      const value = String(seriesSkip[key]);
      skipDraftRef.current = { ...skipDraftRef.current, [key]: value };
      setSkipDraft(skipDraftRef.current);
      event.currentTarget.blur();
    }
  };

  useEffect(() => {
    if (!menuOpen) return;
    const stageWindow = stageRef.current?.ownerDocument?.defaultView || window;
    const measure = () => {
      const stage = stageRef.current?.getBoundingClientRect?.();
      const button = menuButtonRef.current?.getBoundingClientRect?.();
      if (stage && button) setMenuHeight(Math.max(96, button.top - Math.max(8, stage.top) - 16));
    };
    measure();
    const Observer = stageWindow.ResizeObserver;
    const observer = typeof Observer === 'function' ? new Observer(measure) : null;
    if (stageRef.current) observer?.observe(stageRef.current);
    stageWindow.addEventListener('resize', measure);
    return () => { observer?.disconnect(); stageWindow.removeEventListener('resize', measure); };
  }, [menuOpen, fullscreen, windowFill, floating, stageRef]);

  useEffect(() => {
    if (!windowFill) return;
    const stageWindow = stageRef.current?.ownerDocument?.defaultView || window;
    const escape = event => { if (event.key === 'Escape' && !event.defaultPrevented && !event.target.closest?.('.danmaku-settings')) onWindowFill(false); };
    stageWindow.addEventListener('keydown', escape);
    return () => stageWindow.removeEventListener('keydown', escape);
  }, [windowFill, onWindowFill, floating, stageRef]);

  useEffect(() => {
    if (!holdSpeedActive) return;
    explicitPlayKeyAtRef.current = -Infinity;
    idleDeadlineRef.current = 0;
    setMenuOpen(false);
    setDanmakuOpen(false);
    setSelectionPanel(null);
    setControlsHidden(true);
    const stageDocument = stageRef.current?.ownerDocument || document;
    if (controlsRef.current?.contains(stageDocument.activeElement)) stageDocument.activeElement.blur?.();
  }, [holdSpeedActive, stageRef]);

  useEffect(() => {
    const stage = stageRef.current;
    const stageDocument = stage?.ownerDocument || document;
    const stageWindow = stageDocument.defaultView || window;
    let timer;
    let pauseTimer;
    let dragging = false;
    const hide = () => {
      if (available && !media.paused && !menuOpen && !danmakuOpen && !danmakuFocused && !danmakuComposeOpen && !selectionPanel && !episodesOpen && !dragging && !controlsRef.current?.querySelector(':focus-visible')) {
        // Clear pointer focus so the next playback key cannot highlight a hidden button.
        if (controlsRef.current?.contains(stageDocument.activeElement)) stageDocument.activeElement.blur();
        setControlsHidden(true);
      }
    };
    const scheduleHide = () => {
      clearTimeout(timer);
      if (available && !media.paused && !menuOpen && !danmakuOpen && !danmakuFocused && !danmakuComposeOpen && !selectionPanel && !episodesOpen && !dragging) {
        // Fullscreen and source changes keep the deadline set by actual user activity.
        if (!idleDeadlineRef.current) idleDeadlineRef.current = Date.now() + controlsIdleMs;
        timer = setTimeout(hide, Math.max(0, idleDeadlineRef.current - Date.now()));
      }
    };
    const reveal = () => {
      if (holdSpeedActive) return;
      clearTimeout(pauseTimer);
      idleDeadlineRef.current = Date.now() + controlsIdleMs;
      setControlsHidden(false);
      scheduleHide();
    };
    const onPointerLeave = () => { pointerRef.current = null; clearTimeout(timer); hide(); };
    const onKey = event => {
      const physicalKey = event.code || event.key;
      // Keep the release paired across source/effect changes, even if Shift is released first.
      if (event.type === 'keyup' && navigationKeysRef.current.delete(physicalKey)) return;
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
      if (event.key === 'Tab') { reveal(); return; }
      if (menuOpen || danmakuOpen || selectionPanel || ignoresPlaybackShortcut(event.target, event.key)) return;
      const key = shortcutKey(event);
      const action = key && SHORTCUT_ACTIONS.find(item => shortcuts[item.id] === key);
      if (!action) return;
      if (action.id === 'play') {
        if (shortcuts.holdSpeed === key) {
          // Shared Space key separates short tap (play/pause) from long hold (pure 2x):
          // avoid flashing controls on keydown while still revealing immediately when paused.
          if (event.type === 'keydown' && !event.repeat) explicitPlayKeyAtRef.current = Date.now();
          return;
        }
        reveal();
        return;
      }
      if (event.type === 'keydown') {
        navigationKeysRef.current.add(physicalKey);
        // Keyboard-only playback actions must not extend pointer inactivity.
      }
    };
    const onPointerMove = event => {
      const previous = pointerRef.current;
      pointerRef.current = { x: event.screenX, y: event.screenY };
      // Native fullscreen/source changes can dispatch a move without moving the pointer.
      if (previous ? previous.x === event.screenX && previous.y === event.screenY : !event.movementX && !event.movementY) return;
      reveal();
    };
    const startDrag = event => { dragging = !!event.target.closest?.('input[type="range"]'); reveal(); };
    const stopDrag = () => { if (dragging) { dragging = false; reveal(); } };
    const onFocus = event => {
      // Tab and pointerdown reveal immediately; media focus churn is not user activity.
      if (controlsRef.current?.contains(event.target)) reveal();
      else scheduleHide();
    };
    stage?.addEventListener('pointermove', onPointerMove);
    stage?.addEventListener('pointerleave', onPointerLeave);
    stage?.addEventListener('pointerdown', startDrag);
    stage?.addEventListener('focusin', onFocus);
    stage?.addEventListener('focusout', scheduleHide);
    stageWindow.addEventListener('keydown', onKey, true);
    stageWindow.addEventListener('keyup', onKey, true);
    stageWindow.addEventListener('pointerup', stopDrag);
    stageWindow.addEventListener('pointercancel', stopDrag);
    const onBlur = () => { navigationKeysRef.current.clear(); stopDrag(); onPointerLeave(); };
    stageWindow.addEventListener('blur', onBlur);
    // Source changes and automatic handoffs are not user activity.
    if (holdSpeedActive) {
      idleDeadlineRef.current = 0;
      setControlsHidden(true);
    } else if (menuOpen || danmakuOpen || danmakuFocused || danmakuComposeOpen || selectionPanel || (!continuing && !available)) reveal();
    else if (!continuing && media.paused && !(media.ended && autoContinue)) {
      // A native pause can precede ended; explicit key/click pauses already reveal immediately.
      const explicitPlayKey = Date.now() - explicitPlayKeyAtRef.current <= 1000;
      if (autoContinue && controlsHidden && !explicitPlayKey) pauseTimer = setTimeout(() => {
        if (videoRef.current?.paused && !videoRef.current.ended) reveal();
      }, 120);
      else {
        explicitPlayKeyAtRef.current = -Infinity;
        reveal();
      }
    } else {
      explicitPlayKeyAtRef.current = -Infinity;
      scheduleHide();
    }
    return () => {
      clearTimeout(timer);
      clearTimeout(pauseTimer);
      stage?.removeEventListener('pointermove', onPointerMove);
      stage?.removeEventListener('pointerleave', onPointerLeave);
      stage?.removeEventListener('pointerdown', startDrag);
      stage?.removeEventListener('focusin', onFocus);
      stage?.removeEventListener('focusout', scheduleHide);
      stageWindow.removeEventListener('keydown', onKey, true);
      stageWindow.removeEventListener('keyup', onKey, true);
      stageWindow.removeEventListener('pointerup', stopDrag);
      stageWindow.removeEventListener('pointercancel', stopDrag);
      stageWindow.removeEventListener('blur', onBlur);
    };
  }, [portrait, expanded, available, media.paused, media.ended, continuing, autoContinue, holdSpeedActive, menuOpen, danmakuOpen, danmakuFocused, danmakuComposeOpen, selectionPanel, source, floating, stageRef, shortcuts, controlsIdleMs, episodesOpen]);

  useEffect(() => {
    if (floating || portrait || !onSendDanmaku) { setDanmakuFocused(false); setDanmakuComposeOpen(false); }
  }, [floating, portrait, onSendDanmaku]);

  useEffect(() => {
    setMenuOpen(false);
    setDanmakuOpen(false);
    setSelectionPanel(null);
    const video = videoRef.current;
    if (!video) return;
    const sync = () => {
      const rawTime = Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime - (movieClip?.start || 0)) : 0;
      const time = Math.round(rawTime * 10) / 10;
      const duration = movieClip?.duration ?? (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0);
      const width = available ? video.videoWidth : 0;
      const height = available ? video.videoHeight : 0;
      setMedia(prev => (
        prev.paused === video.paused &&
        prev.ended === video.ended &&
        prev.time === time &&
        prev.duration === duration &&
        prev.muted === video.muted &&
        prev.volume === video.volume &&
        prev.width === width &&
        prev.height === height
      ) ? prev : {
        paused: video.paused,
        ended: video.ended,
        time,
        duration,
        muted: video.muted,
        volume: video.volume,
        width,
        height,
      });
    };
    const events = ['play', 'pause', 'ended', 'timeupdate', 'loadedmetadata', 'durationchange', 'volumechange', 'emptied', 'resize'];
    events.forEach(name => video.addEventListener(name, sync));
    sync();
    return () => events.forEach(name => video.removeEventListener(name, sync));
  }, [videoRef, source, available, movieClip]);

  useEffect(() => {
    const stageDocument = stageRef.current?.ownerDocument || document;
    const sync = () => setFullscreen(stageDocument.fullscreenElement === stageRef.current);
    stageDocument.addEventListener('fullscreenchange', sync);
    sync();
    return () => stageDocument.removeEventListener('fullscreenchange', sync);
  }, [floating, stageRef]);

  useEffect(() => {
    if (!expanded) return;
    setClock(formatClock());
    // 只到分钟，15 秒刷新一次即可，不随播放进度重渲染。
    const timer = setInterval(() => setClock(formatClock()), 15000);
    return () => clearInterval(timer);
  }, [expanded]);

  useEffect(() => {
    if (sleepTimer?.kind !== 'minutes' || !sleepTimer.endAt) return;
    setSleepNow(Date.now());
    const timer = setInterval(() => setSleepNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [sleepTimer?.kind, sleepTimer?.endAt]);

  const sleepTimerText = sleepTimer && sleepTimer.kind !== 'off' ? formatSleepTimerRemaining(sleepTimer, sleepNow) : '';

  useEffect(() => {
    if (!menuOpen) return;
    const stageDocument = stageRef.current?.ownerDocument || document;
    menuRef.current?.querySelector('[role="dialog"] select')?.focus?.();
    const outside = event => { if (!menuRef.current?.contains(event.target)) setMenuOpen(false); };
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      setMenuOpen(false); menuButtonRef.current?.focus();
    };
    stageDocument.addEventListener('pointerdown', outside);
    stageDocument.addEventListener('keydown', escape);
    return () => { stageDocument.removeEventListener('pointerdown', outside); stageDocument.removeEventListener('keydown', escape); };
  }, [menuOpen, floating, stageRef]);

  useEffect(() => {
    if (!danmakuOpen) return;
    const stageDocument = stageRef.current?.ownerDocument || document;
    const stageWindow = stageDocument.defaultView || window;
    const measure = () => {
      const stage = stageRef.current?.getBoundingClientRect();
      const controls = controlsRef.current?.getBoundingClientRect();
      if (stage && controls) setDanmakuHeight(Math.max(60, controls.top - stage.top - 12));
    };
    const outside = event => {
      if (!danmakuPanelRef.current?.contains(event.target) && !danmakuButtonRef.current?.contains(event.target)) setDanmakuOpen(false);
    };
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      setDanmakuOpen(false); danmakuButtonRef.current?.focus();
    };
    measure();
    const Observer = stageWindow.ResizeObserver;
    const observer = typeof Observer === 'function' ? new Observer(measure) : null;
    if (stageRef.current) observer?.observe(stageRef.current);
    if (controlsRef.current) observer?.observe(controlsRef.current);
    stageDocument.addEventListener('pointerdown', outside);
    stageDocument.addEventListener('keydown', escape);
    return () => { observer?.disconnect(); stageDocument.removeEventListener('pointerdown', outside); stageDocument.removeEventListener('keydown', escape); };
  }, [danmakuOpen, floating, stageRef]);

  useEffect(() => {
    const nextSid = String(seriesId || '');
    const prevSid = prevSeriesIdRef.current;
    if (nextSid) prevSeriesIdRef.current = nextSid;
    if (prevSid && nextSid && prevSid !== nextSid) {
      setSelectionPanel(panel => (panel === 'episodes' ? null : panel));
    }
  }, [seriesId]);

  useEffect(() => {
    if (!selectionPanel) return;
    const stageDocument = stageRef.current?.ownerDocument || document;
    const stageWindow = stageDocument.defaultView || window;
    const container = selectionPanel === 'rate' ? rateSelectionRef : selectionRef;
    const trigger = { episodes: episodeButtonRef, quality: qualityButtonRef, rate: rateButtonRef }[selectionPanel];
    const selected = container.current?.querySelector('.player-episode-grid [aria-current="true"], [aria-current="true"], [aria-pressed="true"]');
    selected?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest' });
    const measure = () => {
      const stage = stageRef.current?.getBoundingClientRect?.();
      const controls = controlsRef.current?.getBoundingClientRect?.();
      if (stage && controls) setSelectionHeight(Math.max(60, Math.min(440, controls.top - stage.top - 16)));
    };
    const outside = event => { if (!container.current?.contains(event.target)) setSelectionPanel(null); };
    const escape = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      setSelectionPanel(null);
      trigger.current?.focus();
    };
    measure();
    const Observer = stageWindow.ResizeObserver;
    const observer = typeof Observer === 'function' ? new Observer(measure) : null;
    if (stageRef.current) observer?.observe(stageRef.current);
    if (controlsRef.current) observer?.observe(controlsRef.current);
    stageDocument.addEventListener('pointerdown', outside);
    stageDocument.addEventListener('keydown', escape);
    stageWindow.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      stageDocument.removeEventListener('pointerdown', outside);
      stageDocument.removeEventListener('keydown', escape);
      stageWindow.removeEventListener('resize', measure);
    };
  }, [selectionPanel, expanded, floating, stageRef]);

  const toggleSelection = panel => {
    setMenuOpen(false); setDanmakuOpen(false);
    if (panel === 'episodes' && selectionPanel !== panel) onEpisodeMenuOpen?.();
    setSelectionPanel(open => open === panel ? null : panel);
  };

  useEffect(() => () => clearTimeout(episodeClickTimer.current), [selectionPanel, seriesTitle, source]);

  const closeDanmaku = () => { setDanmakuOpen(false); danmakuButtonRef.current?.focus(); };

  const submitDanmaku = async event => {
    event.preventDefault();
    const content = danmakuDraft.trim();
    if (!content || danmakuSending || !onSendDanmaku) return;
    const video = videoRef.current;
    const offsetMs = Math.max(0, Math.round((Number(video?.currentTime) || 0) * 1000));
    const durationMs = Number.isFinite(video?.duration) && video.duration > 0 ? Math.round(video.duration * 1000) : 0;
    setDanmakuSending(true);
    try {
      const ok = await onSendDanmaku(content, offsetMs, durationMs);
      if (ok) {
        setDanmakuDraft('');
        setDanmakuComposeOpen(false);
        danmakuInputRef.current?.blur();
      }
    } finally {
      setDanmakuSending(false);
    }
  };

  const togglePlay = async () => {
    const video = videoRef.current;
    if (!available || !video) return;
    try { if (video.paused) await video.play(); else video.pause(); }
    catch { onError?.('暂时无法播放，请重试本集'); }
  };
  const toggleFloating = async () => {
    const video = videoRef.current;
    if (!available || !video) return;
    try { await onToggleFloating?.(); }
    catch (error) { onError?.(error?.message || '无法切换悬浮窗，请重试'); }
  };
  const seek = event => {
    const video = videoRef.current;
    if (!available || !video || !media.duration) return;
    const target = Math.max(0, Math.min(media.duration, Number(event.target.value)));
    try {
      onSeek?.(target, media.duration);
      video.currentTime = target;
    }
    catch { onError?.('暂时无法跳转，请稍后重试'); }
  };
  const changeVolume = event => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = Number(event.target.value);
    video.muted = video.volume === 0;
  };

  const episodeMemoRef = useRef(null);
  const episodeDeps = [episodes, grouping, cachedEpisodeIndexes, currentIndex, onEpisodeDownload, onEpisodeChange, languageKey];
  if (!episodeMemoRef.current || episodeMemoRef.current.deps.some((val, i) => !Object.is(val, episodeDeps[i]))) {
    episodeMemoRef.current = {
      deps: episodeDeps,
      value: <>
        {grouping && grouping.groups.map(item => <button type="button" key={'group-' + item.number}
          className="player-group-choice" aria-current={item === grouping.active ? 'true' : undefined}
          disabled={!item.playable.length} onClick={() => {
            setSelectionPanel(null); episodeButtonRef.current?.focus(); onEpisodeChange(item.playable[0].vid_index, 0);
          }}>{t('大集 {0} · {1}', [item.number, item.range])}</button>)}
        {grouping && <span className="player-group-heading">{t('当前大集 · 原集')}</span>}
        {(grouping?.active.members || episodes).map(episode => {
          const index = episode.vid_index;
          const downloaded = episode.status === 'completed' && !!episode.fileUrl;
          const stored = episode.locked ? '' : downloaded ? '已下载' : cachedEpisodeIndexes?.has(index) ? '已缓存' : '';
          const label = stored ? t("播放第 {0} 集，{1}", [index, t(stored)]) : t(`播放第 ${index} 集`);
          const canDownload = !episode.locked && episode.status !== 'completed' && !!onEpisodeDownload;
          const play = () => { setSelectionPanel(null); episodeButtonRef.current?.focus(); onEpisodeChange(index); };
          return <button type="button" key={index} aria-label={label} aria-current={index === currentIndex ? 'true' : undefined}
            disabled={episode.locked} title={episode.locked ? t("来源未开放本集") : canDownload ? t("{0} · 双击下载", [label]) : label}
            onClick={event => {
              clearTimeout(episodeClickTimer.current);
              if (!canDownload || !event?.detail) play();
              else episodeClickTimer.current = setTimeout(play, 250);
            }}
            onDoubleClick={canDownload ? () => {
              clearTimeout(episodeClickTimer.current);
              onEpisodeDownload(index);
            } : undefined}>
            {t(index)}{episode.locked && <small>{t("未开放")}</small>}
            {stored && <Check size={13} className="player-episode-check" aria-hidden="true" />}
          </button>;
        })}
      </>,
    };
  }
  const episodeButtons = episodeMemoRef.current.value;

  return (
    <div className={`player-controls ${immersive ? 'player-controls-immersive' : ''} ${effectiveControlsHidden ? 'controls-hidden' : ''}`} role="group" aria-label={t("视频播放控制")}>
      {expanded && <div className="player-now-playing" aria-label={t("当前播放信息")}>
        <div className="player-now-title"><strong title={tc(seriesTitle)}>{(tc(seriesTitle) || t('正在播放'))}</strong><span>{grouping && t('大集 {0}/{1} · 原', [grouping.active.number, grouping.groups.length])}{t("第 {0} 集", [currentIndex])}</span></div>
        <div className="player-now-meta">{t(formatQualityMeta(media.width, media.height))}</div>
        <time className="player-clock" dateTime={clock} aria-label={t(`当前时间 ${clock}`)}>{t(clock)}</time>
      </div>}
      <div ref={controlsRef} className="player-controls-bar" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      {grouping ? <GroupSeek key={currentIndex} group={grouping.active} currentIndex={currentIndex}
        available={available} media={media} onGroupSeek={onGroupSeek} /> :
        <input className="player-controls-seek" type="range" aria-label={t("播放进度")} aria-valuetext={`${formatTime(media.time)} / ${formatTime(media.duration)}`} min="0" max={media.duration || 0} step="0.1" value={Math.min(media.time, media.duration)} disabled={!available || !media.duration} onChange={seek} />}
      <div className="player-controls-row">
        <button type="button" data-player-control aria-label={t(media.paused ? '播放' : '暂停')} title={t(`播放/暂停（${formatShortcut(shortcuts.play, t)}）`)} disabled={!available} onClick={togglePlay}>{media.paused ? <Play size={18} /> : <Pause size={18} />}</button>
        <button type="button" data-player-control aria-label={grouping ? t('下一大集') : t("下一集")} title={grouping ? t('下一大集') : t(`下一集（${formatShortcut(shortcuts.next, t)}）`)} disabled={!nextEpisode} onClick={() => nextEpisode && onEpisodeChange(nextEpisode.vid_index)}>
          <Icon><path d="m5 4 11 8-11 8V4Zm14 0v16" /></Icon>
        </button>
        <span className="player-controls-time">{grouping && t('大集 {0} · 原{1}　', [grouping.active.number, currentIndex])}{t(formatTime(media.time))} / {t(formatTime(media.duration))}</span>
        {danmaku && <div className="player-controls-danmaku">
          <button type="button" data-player-menu className={`danmaku-icon-button ${danmaku.enabled ? 'danmaku-enabled' : ''}`} aria-label={t(`${danmaku.enabled ? '关闭' : '开启'}${danmaku.sourceKind === 'official' ? '时间轴弹幕' : '本集评论'}`)} aria-pressed={danmaku.enabled}
            title={t(danmaku.supported ? (danmaku.sourceKind === 'official' ? '按视频时间展示时间轴弹幕' : '依次展示本集评论，与视频时间无对应') : '仅红果来源的当前集支持弹幕')} disabled={!danmaku.supported} onClick={danmaku.toggle}><span className="danmaku-symbol" aria-hidden="true">{t("弹")}<span className="danmaku-state-mark" /></span></button>
          <button type="button" data-player-menu className="danmaku-icon-button" ref={danmakuButtonRef} aria-label={t("弹幕设置")} title={t("弹幕来源与显示设置")} aria-haspopup="dialog" aria-expanded={danmakuOpen}
            onClick={() => { setMenuOpen(false); setSelectionPanel(null); setDanmakuComposeOpen(false); setDanmakuOpen(open => !open); }}>
            <span className="danmaku-symbol" aria-hidden="true">{t("弹")}<span className="danmaku-settings-mark"><SettingsIcon size={10} /></span></span>
          </button>
          {danmaku && !floating && !portrait && onSendDanmaku && !(fullscreen || windowFill) && (
            <button type="button" data-player-menu className={`danmaku-icon-button ${danmakuComposeOpen ? 'danmaku-enabled' : ''}`}
              aria-label={t('发送时间轴弹幕')} title={t('发送时间轴弹幕')} aria-expanded={danmakuComposeOpen}
              onClick={() => { setMenuOpen(false); setSelectionPanel(null); setDanmakuOpen(false); setDanmakuComposeOpen(open => !open); }}>
              <span className="danmaku-symbol" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="M12 7v6" /><path d="M9 10h6" /></svg></span>
            </button>
          )}
          {danmakuOpen && <DanmakuSettings danmaku={danmaku} onClose={closeDanmaku} panelRef={danmakuPanelRef} maxHeight={danmakuHeight} />}
          {danmakuComposeOpen && !(fullscreen || windowFill) && onSendDanmaku && (
            <form className="player-bar-danmaku player-danmaku-popover" onSubmit={submitDanmaku} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
              <input
                ref={danmakuInputRef}
                autoFocus
                type="text"
                maxLength={50}
                value={danmakuDraft}
                disabled={danmakuSending}
                aria-label={t('发送时间轴弹幕')}
                placeholder={t('发条弹幕…')}
                onFocus={() => setDanmakuFocused(true)}
                onBlur={() => setDanmakuFocused(false)}
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setDanmakuComposeOpen(false);
                  }
                }}
                onChange={event => setDanmakuDraft(event.target.value)}
              />
              <button type="submit" disabled={danmakuSending || !danmakuDraft.trim()}>{t(danmakuSending ? '发送中…' : '发送')}</button>
            </form>
          )}
        </div>}
        {danmaku && !floating && !portrait && onSendDanmaku && (fullscreen || windowFill) && (
          <form className="player-bar-danmaku" onSubmit={submitDanmaku} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
            <input
              ref={danmakuInputRef}
              type="text"
              maxLength={50}
              value={danmakuDraft}
              disabled={danmakuSending}
              aria-label={t('发送时间轴弹幕')}
              placeholder={t('发条弹幕…')}
              onFocus={() => setDanmakuFocused(true)}
              onBlur={() => setDanmakuFocused(false)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.blur();
                }
              }}
              onChange={event => setDanmakuDraft(event.target.value)}
            />
            <button type="submit" disabled={danmakuSending || !danmakuDraft.trim()}>{t(danmakuSending ? '发送中…' : '发送')}</button>
          </form>
        )}
        <div className="player-controls-selection" data-player-menu ref={selectionRef}>
          {onToggleSeriesLock && <button type="button" className={`player-series-lock ${seriesLocked ? 'active' : ''}`}
            aria-label={t(seriesLocked ? '已锁定本剧' : '锁定本剧')} aria-pressed={seriesLocked}
            title={t(seriesLocked ? '滚轮和方向键切换本剧上下集' : '锁定后滚轮和方向键切换本剧上下集')}
            onClick={onToggleSeriesLock}>
            {seriesLocked ? <Lock size={15} /> : <Unlock size={15} />}<span>{t(seriesLocked ? '已锁定本剧' : '锁定本剧')}</span>
          </button>}
          {!!episodes.length && <button type="button" ref={episodeButtonRef} className="player-episodes-trigger" aria-label={t("选集")} aria-haspopup="dialog" aria-expanded={episodesOpen || selectionPanel === 'episodes'}
            onClick={() => toggleSelection('episodes')}>{t("选集")}</button>}
          {onQualityChange && <span className="player-quality-anchor">
            <button type="button" ref={qualityButtonRef} className="player-quality-trigger" aria-label={t("清晰度")} aria-haspopup="dialog" aria-expanded={selectionPanel === 'quality'}
              onClick={() => toggleSelection('quality')}>{t(onlineQuality === 'compat' ? '老电脑' : onlineQuality === 'auto' ? (media.width > 0 && media.height > 0 ? `${Math.min(media.width, media.height)}P` : '自动') : onlineQuality.toUpperCase())}</button>
            {selectionPanel === 'quality' && <div className="player-controls-popover player-quality-popover" role="dialog" aria-label={t("清晰度面板")} style={{ maxHeight: selectionHeight }}>
              {!immersive && <div className="player-popover-heading"><strong>{t("清晰度")}</strong></div>}
              {!immersive && <p className="player-quality-current">{t("当前画面：")}{t(media.width > 0 && media.height > 0 ? `${Math.min(media.width, media.height)}P（${media.width} × ${media.height}）` : '等待视频信息')}</p>}
              <div role="group" aria-label={t("选择播放清晰度")}>
                {ONLINE_QUALITY_OPTIONS.filter(quality => supportsOnlineQuality || quality === 'auto').map(quality => <button type="button" key={quality} aria-label={t('选择 {0}', [t(onlineQualityLabel(quality, { compact: true }))])}
                  aria-pressed={onlineQuality === quality} onClick={() => { setSelectionPanel(null); qualityButtonRef.current?.focus(); if (quality !== onlineQuality) onQualityChange(quality); }}>
                  <span>{t(onlineQualityLabel(quality, { compact: immersive, supported: supportsOnlineQuality }))}</span><span aria-hidden="true">{t(onlineQuality === quality ? '✓' : '')}</span>
                </button>)}
              </div>
              {!immersive && <p className="player-quality-hint">{t(supportsOnlineQuality ? '自动优先1080P，失败后尝试720P和兼容片源。老电脑优先H.264，画质可能降低；开启兼容模式时，已知H.265片源提前转码，CPU较慢仍需等待。手动720P / 1080P保持固定画质；切换保留进度和暂停状态。' : '此来源的清晰度由片源决定，暂不支持指定画质。当前画面分辨率不代表来源的最高画质。')}</p>}
            </div>}
          </span>}
          {selectionPanel === 'episodes' && <div className="player-controls-popover player-episode-popover" role="dialog" aria-label={t("选集面板")} style={{ maxHeight: selectionHeight }}>
            <div className="player-popover-heading"><strong>{t("选集")}</strong><span>{t("第 {0} 集 / 共 {1} 集", [currentIndex, episodes.length])}</span></div>
            {seriesId && typeof onSelectSeason === 'function' && (
              <SeasonSwitcher
                seriesId={seriesId}
                active={selectionPanel === 'episodes'}
                switchingId={switchingSeasonId}
                variant="popover"
                disableUpcoming
                hintText="共 {0} 季"
                onSelectSeason={season => {
                  if (!season || season.upcoming || season.playable === false) return;
                  onSelectSeason(season);
                }}
              />
            )}
            <div className="player-episode-grid">
              {episodeButtons}
            </div>
          </div>}
        </div>
        <div className="player-controls-volume">
          <button type="button" data-player-control aria-label={t(media.muted ? '取消静音' : '静音')} onClick={() => { const video = videoRef.current; if (video) video.muted = !video.muted; }}>
            <Icon><path d="M11 5 6 9H3v6h3l5 4Z" />{media.muted ? <path d="m16 9 5 6m0-6-5 6" /> : <path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />}</Icon>
          </button>
          <input type="range" aria-label={t("音量")} title={shortcuts.volumeDown && shortcuts.volumeUp ? t('音量（减小 {0} / 增大 {1}）', [formatShortcut(shortcuts.volumeDown, t), formatShortcut(shortcuts.volumeUp, t)]) : undefined} aria-valuetext={`${Math.round((media.muted ? 0 : media.volume) * 100)}%`} min="0" max="1" step="0.05" value={media.muted ? 0 : media.volume} onChange={changeVolume} />
        </div>
        {sleepTimerText && onSleepTimerChange && <button type="button" data-player-menu className="player-control-active player-sleep-badge"
          aria-label={t("定时停止")} title={t("定时停止已开启，点击修改或取消")}
          onClick={() => { setDanmakuOpen(false); setSelectionPanel(null); setMenuOpen(true); }}>
          <Icon><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Icon>
          <span>{sleepTimer?.kind === 'episodes' ? t("余 {0} 集", [sleepTimer.remainingEpisodes]) : sleepTimerText}</span>
        </button>}
        {onScreenshot && <button type="button" data-player-control aria-label={t("截取画面")} title={t("截取当前画面并保存为 PNG")} disabled={!available} onClick={onScreenshot}>
          <Icon><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></Icon>
        </button>}
        {!floating && !expanded && onToggleLightsOff && <button type="button" data-player-control className={lightsOff ? 'player-control-active' : undefined} aria-label={t(lightsOff ? '开灯' : '关灯')} title={t(lightsOff ? '开灯（恢复周围亮度，也可按 Esc）' : '关灯：压暗周边界面，聚焦画面')} aria-pressed={lightsOff}
          onClick={() => onToggleLightsOff(!lightsOff)}>
          {lightsOff ? <Sun size={18} /> : <Moon size={18} />}
        </button>}
        {!floating && !portrait && !fullscreen && !immersive && <button type="button" data-player-control aria-label={t(windowFill ? '退出窗口全屏' : '窗口全屏')} title={t(windowFill ? '退出窗口全屏（Esc）' : '铺满当前窗口，保留弹幕')} aria-pressed={windowFill}
          onClick={() => onWindowFill(!windowFill)}>
          <Icon><rect x="3" y="5" width="18" height="14" rx="1" /><path d="M3 8h18" /></Icon>
        </button>}
        <button type="button" data-player-control aria-label={t(expanded ? '退出全屏' : '全屏')} title={t(expanded ? '退出全屏（{0}）' : portrait ? '填满当前窗口（{0}）' : '全屏（{0}）', [formatShortcut(shortcuts.fullscreen, t)])} onClick={onToggleFullscreen}>
          <Icon><path d={expanded ? 'M9 3v6H3m12-6v6h6M9 21v-6H3m12 6v-6h6' : 'M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6'} /></Icon>
        </button>
        <button type="button" data-player-control className="player-controls-pip" aria-label={t(floating ? '退出画中画' : '画中画')} aria-pressed={floating}
          title={t(floating ? '返回主窗口' : '画中画：在设置中选择系统原生或应用自带小窗')}
          disabled={!available} onClick={toggleFloating}>
          <PictureInPicture size={18} />
        </button>
        <div className="player-controls-options player-rate-options" data-player-menu ref={rateSelectionRef}>
          <button type="button" ref={rateButtonRef} className="player-controls-rate"
            aria-label={t("播放速度")} title={t("播放速度")} aria-haspopup="dialog"
            aria-expanded={selectionPanel === 'rate'} onClick={() => toggleSelection('rate')}>{t(rate)}×</button>
          {selectionPanel === 'rate' && <div className="player-controls-popover player-rate-popover" role="dialog" aria-label={t("播放速度")} style={{ maxHeight: selectionHeight }}>
            <div className="player-popover-heading"><strong>{t("播放速度")}</strong></div>
            <div className="player-rate-grid">
              {PLAYBACK_RATES.map(value => <button type="button" key={value} aria-pressed={rate === value} onClick={() => {
                if (rate !== value) onRateChange(value);
                setSelectionPanel(null);
                rateButtonRef.current?.focus();
              }}>{t(value)}×</button>)}
            </div>
          </div>}
        </div>
        <div className="player-controls-options" data-player-menu ref={menuRef}>
          <button type="button" ref={menuButtonRef} aria-label={t("更多播放选项")} title={t("更多播放选项")} aria-haspopup="dialog" aria-expanded={menuOpen} onClick={() => { setDanmakuOpen(false); setSelectionPanel(null); setMenuOpen(open => !open); }}>
            <Icon><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></Icon>
          </button>
          {menuOpen && <div className="player-controls-menu" style={{ maxHeight: menuHeight }} role="dialog" aria-label={t("播放选项")}>
            {!immersive && <>
            <label className="player-picture-mode">{t("画面模式")}<select aria-label={t("画面模式")} aria-describedby="picture-mode-hint" value={pictureMode} onChange={event => onPictureModeChange(event.target.value)}>
              <option value="fit">{t("适应窗口")}</option>
              <option value="width">{t("保持宽度")}</option>
            </select></label>
            <span id="picture-mode-hint">{t(pictureMode === 'width' ? '按宽度显示，上下可能裁剪。按剧单独记忆。' : '完整显示，随窗口缩放。按剧单独记忆。')}</span>
            </>}
            {onSleepTimerChange && <label className="player-sleep-timer">{t("定时停止")}<select aria-label={t("定时停止")} value={sleepTimer?.mode || 'off'} onChange={event => onSleepTimerChange(event.target.value)}>
              {SLEEP_TIMER_OPTIONS.map(option => <option key={option.id} value={option.id}>{t(option.label)}</option>)}
            </select></label>}
            {onSeriesSkipChange && <div className="player-series-skip" role="group" aria-label={t('本剧跳过片头与片尾')}>
              <strong>{t('本剧跳过片头与片尾')}</strong>
              <label>{t('跳过片头')}<input type="number" inputMode="numeric" min="0" max={SERIES_SKIP_SECONDS_MAX} step="1" aria-label={t('跳过片头秒数')} value={skipDraft.intro}
                onChange={event => changeSkipDraft('intro', event.target.value)} onBlur={() => commitSkipDraft('intro')} onKeyDown={skipInputKeyDown('intro')} /></label>
              <label>{t('跳过片尾')}<input type="number" inputMode="numeric" min="0" max={SERIES_SKIP_SECONDS_MAX} step="1" aria-label={t('跳过片尾秒数')} value={skipDraft.outro}
                onChange={event => changeSkipDraft('outro', event.target.value)} onBlur={() => commitSkipDraft('outro')} onKeyDown={skipInputKeyDown('outro')} /></label>
              <span>{t('单位：秒。0 为关闭；只对当前剧生效，片尾到点后按“连播”设置切集。')}</span>
            </div>}
            {enhancement && <VideoEnhancementControls enhancement={enhancement} available={available} />}
            {!floating && (onWindowOpacityChange || onToggleMousePassthrough || onTogglePortraitFit) && <div className="player-desktop-ux" role="group" aria-label={t('窗口工具')}>
              <strong>{t('窗口工具')}</strong>
              {onWindowOpacityChange && <label className="player-opacity-row">
                <span>{t('窗口透明度')} · {Math.round((Number.isFinite(windowOpacity) ? windowOpacity : 1) * 100)}%</span>
                <input type="range" min="0.25" max="1" step="0.05" aria-label={t('窗口透明度')}
                  value={Number.isFinite(windowOpacity) ? windowOpacity : 1}
                  onChange={event => onWindowOpacityChange(Number(event.target.value))} />
              </label>}
              {onToggleMousePassthrough && <>
                <button type="button" className={mousePassthrough?.enabled ? 'is-active' : undefined}
                  aria-pressed={Boolean(mousePassthrough?.enabled)}
                  onClick={() => { setMenuOpen(false); void onToggleMousePassthrough(); }}>
                  {t(mousePassthrough?.enabled ? '关闭鼠标穿透' : '开启鼠标穿透')}
                </button>
                <span className="player-desktop-ux-hint">
                  {mousePassthrough?.accelerator
                    ? t('快捷键：{0}（也可在托盘恢复）', [mousePassthrough.accelerator.replaceAll('CommandOrControl', navigator.platform?.includes('Mac') ? 'Cmd' : 'Ctrl').replaceAll('Command', 'Cmd').replaceAll('Control', 'Ctrl')])
                    : t('未设置快捷键，开启后请在系统托盘恢复')}
                </span>
              </>}
              {onTogglePortraitFit && <button type="button" className={portraitFitted ? 'is-active' : undefined}
                aria-pressed={Boolean(portraitFitted)}
                onClick={() => { setMenuOpen(false); void onTogglePortraitFit(); }}>
                {t(portraitFitted ? '恢复窗口尺寸' : '竖屏贴合窗口')}
              </button>}
            </div>}
            {onOpenSettings && <button type="button" aria-label={t("播放设置")} onClick={() => { setMenuOpen(false); onOpenSettings(); }}>{t("播放设置")}</button>}
            {SHORTCUT_ACTIONS.map(action => <span key={action.id}>{t(formatShortcut(shortcuts[action.id], t))}：{t(action.label)}</span>)}
          </div>}
        </div>
      </div>
      </div>
    </div>
  );
}
