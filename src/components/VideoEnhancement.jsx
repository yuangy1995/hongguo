import { t, useLanguage } from '../i18n';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  buildVideoFilterCss,
  createAnime4KRenderer,
  createAnime4KSession,
  DEFAULT_COLOR_ADJUSTMENT,
  effectiveEnhancementMode,
  isDefaultColorAdjustment,
  normalizeColorAdjustment,
  normalizeEnhancement,
  sharpenKernel,
} from '../videoEnhancement';
import {
  AUDIO_PRESETS,
  AUDIO_STORAGE_KEY,
  applyAudioEnhancementToVideo,
  disposeAudioEnhancementForVideo,
  normalizeAudioEnhancement,
} from '../audioEnhancement';
import { SoftKnob, useSkin } from './SoftControls';
import './VideoEnhancement.css';

const STORAGE_KEY = 'hongguo:video-enhancement';
const COLOR_STORAGE_KEY = 'hongguo:video-color';
// The player can remount when its window changes. The previous GPU release
// still belongs to this app session even if React replaces the canvas.
const anime4kSession = createAnime4KSession();
const GPU_FALLBACK_MESSAGE = '显卡增强未能安全释放；已恢复原画，重启应用后可再试';

export function usePlaybackGpuState() {
  const [state, setState] = useState(null);
  useEffect(() => {
    const api = window.electronAPI;
    if (!api.getPlaybackGpuState) return;
    let listening = true;
    let receivedEvent = false;
    const unsubscribe = api.onPlaybackGpuState?.(next => {
      receivedEvent = true;
      setState(next);
    });
    api.getPlaybackGpuState().then(next => {
      if (listening && !receivedEvent) setState(next);
    }).catch(() => {});
    return () => { listening = false; unsubscribe?.(); };
  }, []);
  return state;
}

export function useVideoEnhancement(gpuState) {
  const [settings, setSettings] = useState(() => {
    try { return normalizeEnhancement(JSON.parse(localStorage.getItem(STORAGE_KEY))); }
    catch { return normalizeEnhancement(null); }
  });
  const [color, setColor] = useState(() => {
    try { return normalizeColorAdjustment(JSON.parse(localStorage.getItem(COLOR_STORAGE_KEY))); }
    catch { return normalizeColorAdjustment(null); }
  });
  const [audio, setAudio] = useState(() => {
    try { return normalizeAudioEnhancement(JSON.parse(localStorage.getItem(AUDIO_STORAGE_KEY))); }
    catch { return normalizeAudioEnhancement(null); }
  });
  const [status, setStatus] = useState({ state: 'idle', message: '' });
  const [anime4kOptedIn, setAnime4KOptedIn] = useState(false);
  const anime4kRequiresOptIn = gpuState?.anime4kRequiresOptIn ?? (window.electronAPI.platform === 'darwin');
  const enhancementBlocked = useSyncExternalStore(anime4kSession.subscribe, anime4kSession.isBlocked);
  const anime4kSuspended = enhancementBlocked || (anime4kRequiresOptIn && gpuState?.gpuInterrupted === true);
  const [saveError, setSaveError] = useState(false);
  const update = useCallback(patch => {
    if (patch.mode === 'anime4k' && anime4kSuspended) return;
    if (patch.mode !== undefined) setAnime4KOptedIn(patch.mode === 'anime4k');
    setSettings(current => normalizeEnhancement({ ...current, ...patch }));
  }, [anime4kSuspended]);
  const updateColor = useCallback(patch => {
    setColor(current => normalizeColorAdjustment({ ...current, ...patch }));
  }, []);
  const resetColor = useCallback(() => {
    setColor({ ...DEFAULT_COLOR_ADJUSTMENT });
  }, []);
  const updateAudio = useCallback(patch => {
    setAudio(current => normalizeAudioEnhancement({ ...current, ...patch }));
  }, []);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); setSaveError(false); }
    catch { setSaveError(true); }
  }, [settings]);
  useEffect(() => {
    try { localStorage.setItem(COLOR_STORAGE_KEY, JSON.stringify(color)); }
    catch {}
  }, [color]);
  useEffect(() => {
    try { localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(audio)); }
    catch {}
  }, [audio]);
  const mode = effectiveEnhancementMode(settings.mode, {
    requiresOptIn: anime4kRequiresOptIn, optedIn: anime4kOptedIn, suspended: anime4kSuspended,
  });
  return {
    ...settings,
    mode,
    color,
    audio,
    anime4kRequiresOptIn,
    anime4kSuspended,
    update,
    updateColor,
    resetColor,
    updateAudio,
    status,
    setStatus,
    saveError,
  };
}

export function VideoEnhancementControls({ enhancement, available = true }) {
  useLanguage();
  const skin = useSkin();
  const {
    mode, strength, anime4kRequiresOptIn, anime4kSuspended, update, status, saveError,
    color = DEFAULT_COLOR_ADJUSTMENT, updateColor, resetColor,
    audio = { preset: 'off', gain: 100 }, updateAudio,
  } = enhancement;
  const colorCustomized = !isDefaultColorAdjustment(color);
  return <div className="video-enhancement-settings">
    <label>{t("画质增强")}<select aria-label={t("画质增强")} value={mode} disabled={!available} onChange={event => update({ mode: event.target.value })}>
        <option value="original">{t("原画")}</option>
        <option value="sharpen">{t("锐化")}</option>
        <option value="anime4k" disabled={anime4kSuspended}>Anime4K 2×</option>
      </select>
    </label>
    {mode === 'sharpen' && (skin === 'soft' ? (
      <div>
        <span className="settings-label">{t("锐化强度")}</span>
        <SoftKnob
          min={0}
          max={100}
          step={5}
          unit="%"
          value={strength}
          ariaLabel={t("锐化强度")}
          onChange={val => available && update({ strength: val })}
        />
      </div>
    ) : <label className="video-enhancement-strength">{t("锐化强度")}<input aria-label={t("锐化强度")} type="range" min="0" max="100" step="5" value={strength}
        disabled={!available} onChange={event => update({ strength: Number(event.target.value) })} />
      <output>{strength}%</output>
    </label>)}
    {updateColor && <details className="video-enhancement-section">
      <summary>{t("色彩微调")}{colorCustomized ? ` · ${t("已调整")}` : ''}</summary>
      <label className="video-enhancement-strength">{t("亮度")}<input aria-label={t("亮度")} type="range" min="50" max="150" step="5" value={color.brightness}
        disabled={!available} onChange={event => updateColor({ brightness: Number(event.target.value) })} /><output>{color.brightness}%</output></label>
      <label className="video-enhancement-strength">{t("对比度")}<input aria-label={t("对比度")} type="range" min="50" max="150" step="5" value={color.contrast}
        disabled={!available} onChange={event => updateColor({ contrast: Number(event.target.value) })} /><output>{color.contrast}%</output></label>
      <label className="video-enhancement-strength">{t("饱和度")}<input aria-label={t("饱和度")} type="range" min="0" max="200" step="5" value={color.saturate}
        disabled={!available} onChange={event => updateColor({ saturate: Number(event.target.value) })} /><output>{color.saturate}%</output></label>
      <label className="video-enhancement-strength">{t("色温")}<input aria-label={t("色温")} type="range" min="-50" max="50" step="5" value={color.warmth}
        disabled={!available} onChange={event => updateColor({ warmth: Number(event.target.value) })} /><output>{color.warmth > 0 ? `+${color.warmth}` : color.warmth}</output></label>
      {colorCustomized && resetColor && <button type="button" className="video-enhancement-reset" onClick={resetColor}>{t("恢复默认色彩")}</button>}
    </details>}
    {updateAudio && <div className="video-enhancement-audio">
      <label>{t("音效增强")}<select aria-label={t("音效增强")} value={audio.preset} disabled={!available} onChange={event => updateAudio({ preset: event.target.value })}>
        {AUDIO_PRESETS.map(item => <option key={item.id} value={item.id}>{t(item.label)}</option>)}
      </select></label>
      <label className="video-enhancement-strength">{t("音量增益")}<input aria-label={t("音量增益")} type="range" min="100" max="300" step="10" value={audio.gain}
        disabled={!available} onChange={event => updateAudio({ gain: Number(event.target.value) })} /><output>{audio.gain}%</output></label>
    </div>}
    <p className="video-enhancement-note">{t("只增强播放画面与音效，下载文件保持原画。")}</p>
    {anime4kSuspended ? (
      <p className="video-enhancement-note enhancement-error" role="status">{t("显卡发生异常，重启应用后可重新开启 Anime4K。")}</p>
    ) : anime4kRequiresOptIn && (
      <p className="video-enhancement-note">{t("此 macOS 版本需手动开启 Anime4K，仅在本次运行生效，可能导致显卡进程异常。")}</p>
    )}
    {mode === 'anime4k' && <p className="video-enhancement-note">{t("适合动漫；支持 1080p 及以下片源，真人画面可能偏平滑。")}</p>}
    {status.message && <p className={`video-enhancement-note ${status.state === 'error' ? 'enhancement-error' : ''}`} role="status">{t(status.message)}</p>}
    {saveError && <p className="video-enhancement-note" role="status">{t("设置未能保存，下次打开可能恢复默认。")}</p>}
  </div>;
}

export default function VideoEnhancement({ videoRef, source, available = true, enhancement }) {
  useLanguage();
  const { mode, strength, color = DEFAULT_COLOR_ADJUSTMENT, audio, setStatus } = enhancement;
  const canvasRef = useRef(null);
  const audioVideoRef = useRef(null);
  const filterId = `video-sharpen-${useId().replace(/:/g, '')}`;

  // 应用 Web Audio 音效预设与音量增益（惰性挂载，原声 100% 时零开销）
  useEffect(() => {
    const video = videoRef.current;
    if (audioVideoRef.current && audioVideoRef.current !== video) {
      disposeAudioEnhancementForVideo(audioVideoRef.current);
      audioVideoRef.current = null;
    }
    if (!video || !available || !audio) return;
    try {
      const result = applyAudioEnhancementToVideo(video, audio);
      if (result?.attached) audioVideoRef.current = video;
    } catch {
      /* AudioContext unavailable or restricted */
    }
  }, [videoRef, source, available, audio?.preset, audio?.gain]);

  // 播放器卸载时显式断开节点并关闭 AudioContext，避免累积音频上下文
  useEffect(() => () => {
    if (audioVideoRef.current) {
      disposeAudioEnhancementForVideo(audioVideoRef.current);
      audioVideoRef.current = null;
    }
  }, []);

  // 基础色彩微调（亮度 / 对比度 / 饱和度 / 色温）独立于锐化/Anime4K，支持在所有模式下叠加生效
  useLayoutEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    if (!available || !source) {
      video.style.filter = '';
      canvas.style.filter = '';
      return;
    }
    const videoFilter = buildVideoFilterCss({ sharpenFilterId: mode === 'sharpen' ? filterId : '', color });
    const canvasFilter = buildVideoFilterCss({ color });
    video.style.filter = videoFilter;
    canvas.style.filter = canvasFilter;
    return () => {
      video.style.filter = '';
      canvas.style.filter = '';
    };
  }, [videoRef, source, available, mode, filterId, color.brightness, color.contrast, color.saturate, color.warmth]);

  useLayoutEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    canvas.style.visibility = 'hidden';
    setStatus(current => current.state === 'idle' && current.message === '' ? current : { state: 'idle', message: '' });
    if (!available || !source || mode === 'original') return;
    if (mode === 'sharpen') {
      setStatus({ state: 'ready', message: '锐化已开启' });
      return;
    }

    const abort = new AbortController();
    let renderer;
    let pending = null;
    let failed = false;
    let frameId = null;
    let rafId = null;
    let drawing = false;
    let redraw = false;
    let revision = 0;
    const visible = () => !document.hidden && document.pictureInPictureElement !== video;
    const cancelFrame = () => {
      if (frameId !== null) video.cancelVideoFrameCallback?.(frameId);
      if (rafId !== null) cancelAnimationFrame(rafId);
      frameId = rafId = null;
    };
    const retireRenderer = () => {
      anime4kSession.retire(renderer, pending);
      renderer = null;
    };
    const fail = error => {
      if (error.code === 'GPU_DEVICE_LOST' || error.code === 'GPU_RELEASE_FAILED') anime4kSession.block();
      if (abort.signal.aborted || failed) return;
      failed = true;
      cancelFrame();
      canvas.style.visibility = 'hidden';
      retireRenderer();
      setStatus({ state: 'error', message: error.name === 'SecurityError'
        ? '此片源限制画面处理；已恢复原画，可改用锐化'
        : (/^[\u4e00-\u9fff]/.test(error.message || '') ? error.message : '此片源暂不支持画质增强；已恢复原画，可改用锐化') });
    };
    const schedule = () => {
      cancelFrame();
      if (abort.signal.aborted || failed || !visible() || video.paused || video.ended || video.seeking) return;
      if (video.requestVideoFrameCallback) frameId = video.requestVideoFrameCallback(() => { frameId = null; draw(); });
      else rafId = requestAnimationFrame(() => { rafId = null; draw(); });
    };
    const draw = async () => {
      if (abort.signal.aborted || failed || !visible() || video.seeking || video.readyState < 2) return;
      if (!renderer) { await initialize(); return; }
      if (drawing) { redraw = true; return; }
      drawing = true;
      const drawRevision = revision;
      try {
        const rendered = await renderer.draw();
        if (!abort.signal.aborted && !failed && visible() && !video.seeking && drawRevision === revision && rendered) {
          canvas.style.visibility = 'visible';
          setStatus(current => current.state === 'ready' ? current : { state: 'ready', message: 'Anime4K 2× 已开启' });
        }
      } catch (error) {
        if (error?.code === 'DIMENSION_CHANGED') {
          revision++;
          canvas.style.visibility = 'hidden';
          retireRenderer();
          redraw = false;
          if (!abort.signal.aborted && !failed) void initialize();
          return;
        }
        fail(error);
      }
      finally {
        drawing = false;
        if (redraw) { redraw = false; draw(); }
        else schedule();
      }
    };
    const initialize = () => {
      if (pending || renderer || failed || abort.signal.aborted || !visible() || video.readyState < 2 || !video.videoWidth) return;
      pending = (async () => {
        const ready = await anime4kSession.ready(abort.signal);
        if (failed || !visible()) return;
        if (!ready) { fail(new Error(GPU_FALLBACK_MESSAGE)); return; }
        setStatus({ state: 'loading', message: '正在准备 Anime4K…' });
        const next = await createAnime4KRenderer(video, canvas, { signal: abort.signal, onError: fail });
        if (abort.signal.aborted || failed) return next.dispose();
        renderer = next;
      })().catch(error => {
        if (error.name !== 'AbortError') fail(error);
      }).finally(() => {
        pending = null;
        if (renderer) void draw();
      });
    };
    const invalidate = () => { revision++; cancelFrame(); canvas.style.visibility = 'hidden'; };
    const refresh = () => { cancelFrame(); draw(); };
    const visibilityChange = () => { if (visible()) refresh(); else invalidate(); };
    const events = ['loadeddata', 'seeked', 'play', 'pause', 'ended', 'resize'];
    events.forEach(event => video.addEventListener(event, refresh));
    video.addEventListener('seeking', invalidate);
    video.addEventListener('emptied', invalidate);
    video.addEventListener('enterpictureinpicture', visibilityChange);
    video.addEventListener('leavepictureinpicture', visibilityChange);
    document.addEventListener('visibilitychange', visibilityChange);
    initialize();
    return () => {
      invalidate();
      abort.abort();
      retireRenderer();
      events.forEach(event => video.removeEventListener(event, refresh));
      video.removeEventListener('seeking', invalidate);
      video.removeEventListener('emptied', invalidate);
      video.removeEventListener('enterpictureinpicture', visibilityChange);
      video.removeEventListener('leavepictureinpicture', visibilityChange);
      document.removeEventListener('visibilitychange', visibilityChange);
    };
  }, [videoRef, source, available, mode, filterId, setStatus]);

  return <>
    <svg className="video-enhancement-filter" aria-hidden="true" focusable="false">
      <defs><filter id={filterId} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
        <feConvolveMatrix order="3" kernelMatrix={sharpenKernel(strength).join(' ')} divisor="1" bias="0" edgeMode="duplicate" preserveAlpha="true" />
      </filter></defs>
    </svg>
    <canvas ref={canvasRef} className="video-enhancement-canvas" aria-hidden="true" />
  </>;
}
