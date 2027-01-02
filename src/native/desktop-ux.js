const { normalizeBossKey } = require('./boss-key');

const MIN_OPACITY = 0.25;
const MAX_OPACITY = 1;
const DEFAULT_PASSTHROUGH_KEY = 'CommandOrControl+Shift+T';

function normalizePassthroughKey(accelerator) {
  const cleaned = String(accelerator ?? '').trim();
  if (!cleaned) return '';
  if (cleaned.length > 64) throw new Error('快捷键格式无效');
  const validated = normalizeBossKey({ enabled: true, accelerator: cleaned }).accelerator;
  const parts = cleaned.split('+').map(part => part.trim()).filter(Boolean);
  const usesCommandOrControl = parts.slice(0, -1).some(part => /^(?:commandorcontrol|cmdorctrl)$/i.test(part));
  if (!usesCommandOrControl) return validated;
  const platformMod = process.platform === 'darwin' ? 'Command' : 'Control';
  return validated.split('+').map((part, idx, arr) => (
    idx < arr.length - 1 && part === platformMod ? 'CommandOrControl' : part
  )).join('+');
}

function clampOpacity(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return MAX_OPACITY;
  return Math.max(MIN_OPACITY, Math.min(MAX_OPACITY, Math.round(num * 100) / 100));
}

function computePortraitFitBounds(currentBounds, workArea, videoWidth, videoHeight) {
  const vw = Number(videoWidth);
  const vh = Number(videoHeight);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
    throw new Error('视频画面尺寸尚未就绪，请开始播放后再试');
  }
  const area = {
    x: Number(workArea?.x) || 0,
    y: Number(workArea?.y) || 0,
    width: Math.max(480, Number(workArea?.width) || 1280),
    height: Math.max(560, Number(workArea?.height) || 800),
  };
  const ratio = vw / vh;
  const maxHeight = Math.max(560, Math.floor(area.height * 0.88));
  const maxWidth = Math.max(360, Math.floor(area.width * 0.88));
  const chromeHeight = 56;
  const preferredHeight = Math.min(maxHeight, Math.max(600, Number(currentBounds?.height) || maxHeight));
  let videoH = Math.max(360, preferredHeight - chromeHeight);
  let width = Math.round(videoH * ratio);
  if (width > maxWidth) {
    width = maxWidth;
    videoH = Math.round(width / ratio);
  }
  const minW = ratio < 0.85 ? 420 : 520;
  width = Math.max(minW, Math.min(maxWidth, width));
  const height = Math.max(560, Math.min(maxHeight, videoH + chromeHeight));
  const cx = Number.isFinite(currentBounds?.x) ? currentBounds.x + Math.round((currentBounds.width || width) / 2) : area.x + Math.round(area.width / 2);
  const cy = Number.isFinite(currentBounds?.y) ? currentBounds.y + Math.round((currentBounds.height || height) / 2) : area.y + Math.round(area.height / 2);
  const x = Math.max(area.x, Math.min(area.x + area.width - width, cx - Math.round(width / 2)));
  const y = Math.max(area.y, Math.min(area.y + area.height - height, cy - Math.round(height / 2)));
  return { x, y, width, height };
}

function createDesktopUxController({
  powerSaveBlocker,
  globalShortcut,
  screen,
  getMainWindow,
  getSettings,
  saveSettingsPatch,
  sendToRenderer,
  getConflictingShortcut = null,
  getWindowLayout = () => 'landscape',
  onPortraitFitLayout = null,
  onPassthroughChange = null,
  hasRecoveryTray = () => false,
}) {
  let opacity = MAX_OPACITY;
  let passthrough = false;
  let previousAlwaysOnTop = null;
  let passthroughKey = '';
  let passthroughShortcutRegistered = false;
  let keepAwakeBlockerId = null;
  let portraitFitted = false;
  let preFitBounds = null;
  let preFitLayout = 'landscape';

  const mainWin = () => {
    const win = getMainWindow?.();
    return win && !win.isDestroyed?.() ? win : null;
  };

  function getOpacity() {
    const win = mainWin();
    if (win && typeof win.getOpacity === 'function') {
      try { opacity = clampOpacity(win.getOpacity()); } catch {}
    }
    return opacity;
  }

  function setOpacity(value) {
    opacity = clampOpacity(value);
    const win = mainWin();
    if (win && typeof win.setOpacity === 'function') {
      try { win.setOpacity(opacity); } catch {}
    }
    sendToRenderer?.('window-opacity-changed', opacity);
    return { success: true, opacity };
  }

  function getMousePassthrough() {
    return {
      enabled: passthrough,
      accelerator: passthroughKey,
      registered: passthroughShortcutRegistered,
    };
  }

  function setMousePassthrough(enabled) {
    const next = Boolean(enabled);
    const win = mainWin();
    if (next && !win) return { success: false, error: '主窗口不可用' };
    if (next === passthrough) return { success: true, ...getMousePassthrough() };
    passthrough = next;
    if (win) {
      if (next) {
        try { previousAlwaysOnTop = Boolean(win.isAlwaysOnTop?.()); } catch { previousAlwaysOnTop = null; }
        try { win.setAlwaysOnTop?.(true, 'floating'); } catch { try { win.setAlwaysOnTop?.(true); } catch {} }
        try { win.setIgnoreMouseEvents?.(true, { forward: true }); } catch { try { win.setIgnoreMouseEvents?.(true); } catch {} }
      } else {
        try { win.setIgnoreMouseEvents?.(false); } catch {}
        if (previousAlwaysOnTop !== null) {
          try { win.setAlwaysOnTop?.(previousAlwaysOnTop); } catch {}
          previousAlwaysOnTop = null;
        }
      }
    }
    onPassthroughChange?.(passthrough);
    sendToRenderer?.('mouse-passthrough-state', getMousePassthrough());
    return { success: true, ...getMousePassthrough() };
  }

  function registerPassthroughShortcut(nextKey) {
    if (passthroughKey && passthroughShortcutRegistered && globalShortcut?.unregister) {
      try { globalShortcut.unregister(passthroughKey); } catch {}
    }
    passthroughShortcutRegistered = false;
    passthroughKey = nextKey;
    if (!nextKey || !globalShortcut?.register) return true;
    try {
      const ok = globalShortcut.register(nextKey, () => { setMousePassthrough(!passthrough); });
      passthroughShortcutRegistered = ok !== false;
      return passthroughShortcutRegistered;
    } catch {
      passthroughShortcutRegistered = false;
      return false;
    }
  }

  async function setMousePassthroughKey(accelerator) {
    const normalized = normalizePassthroughKey(accelerator);
    if (normalized && typeof getConflictingShortcut === 'function') {
      const conflict = getConflictingShortcut(normalized);
      if (conflict) return { success: false, error: `该快捷键与「${conflict}」冲突` };
    }
    const previousKey = passthroughKey;
    const registered = registerPassthroughShortcut(normalized);
    if (normalized && !registered) {
      registerPassthroughShortcut(previousKey);
      return { success: false, error: '该快捷键已被系统或其他应用占用，请更换' };
    }
    if (!normalized && passthrough && !hasRecoveryTray?.()) {
      setMousePassthrough(false);
    }
    if (typeof saveSettingsPatch === 'function') {
      await saveSettingsPatch({ mouse_passthrough_key: normalized });
    }
    sendToRenderer?.('mouse-passthrough-state', getMousePassthrough());
    return { success: true, ...getMousePassthrough() };
  }

  function setKeepAwake(enabled) {
    const want = Boolean(enabled);
    if (want) {
      if (keepAwakeBlockerId === null && powerSaveBlocker?.start) {
        try { keepAwakeBlockerId = powerSaveBlocker.start('prevent-display-sleep'); } catch { keepAwakeBlockerId = null; }
      }
    } else if (keepAwakeBlockerId !== null) {
      try {
        if (powerSaveBlocker?.isStarted?.(keepAwakeBlockerId) !== false) powerSaveBlocker?.stop?.(keepAwakeBlockerId);
      } catch {}
      keepAwakeBlockerId = null;
    }
    return { success: true, active: keepAwakeBlockerId !== null };
  }

  function getPortraitFit() {
    return { fitted: portraitFitted };
  }

  function clearPortraitFit() {
    if (!portraitFitted) return;
    portraitFitted = false;
    preFitBounds = null;
    sendToRenderer?.('portrait-fit-state', getPortraitFit());
  }

  function restorePortraitWindow() {
    const win = mainWin();
    const targetBounds = preFitBounds;
    const targetLayout = preFitLayout;
    portraitFitted = false;
    preFitBounds = null;
    if (win && targetBounds) {
      if (typeof onPortraitFitLayout === 'function') onPortraitFitLayout(targetLayout, targetBounds, win);
      else win.setBounds?.(targetBounds);
    }
    sendToRenderer?.('portrait-fit-state', getPortraitFit());
    return { success: true, fitted: false };
  }

  function fitPortraitWindow({ videoWidth, videoHeight, restore = false } = {}) {
    if (restore || (portraitFitted && !videoWidth && !videoHeight)) return restorePortraitWindow();
    const win = mainWin();
    if (!win) return { success: false, error: '主窗口不可用' };
    if (win.isFullScreen?.()) return { success: false, error: '请先退出系统全屏再贴合窗口' };
    const currentBounds = win.getBounds?.() || { x: 100, y: 100, width: 1200, height: 760 };
    const display = screen?.getDisplayMatching?.(currentBounds) || screen?.getPrimaryDisplay?.();
    const nextBounds = computePortraitFitBounds(currentBounds, display?.workArea, videoWidth, videoHeight);
    if (!portraitFitted) {
      preFitBounds = { ...currentBounds };
      preFitLayout = getWindowLayout?.() || 'landscape';
    }
    const targetLayout = videoHeight > videoWidth ? 'portrait' : 'landscape';
    if (typeof onPortraitFitLayout === 'function') onPortraitFitLayout(targetLayout, nextBounds, win);
    else win.setBounds?.(nextBounds);
    portraitFitted = true;
    sendToRenderer?.('portrait-fit-state', getPortraitFit());
    return { success: true, fitted: true, bounds: nextBounds };
  }

  function start() {
    const settings = getSettings?.() || {};
    const key = settings.mouse_passthrough_key === undefined
      ? DEFAULT_PASSTHROUGH_KEY
      : String(settings.mouse_passthrough_key || '').trim();
    passthroughKey = '';
    if (key) registerPassthroughShortcut(key);
  }

  function onWindowClosed() {
    setKeepAwake(false);
    opacity = MAX_OPACITY;
    passthrough = false;
    previousAlwaysOnTop = null;
    portraitFitted = false;
    preFitBounds = null;
  }

  function dispose() {
    setKeepAwake(false);
    if (passthrough) {
      try { mainWin()?.setIgnoreMouseEvents?.(false); } catch {}
      if (previousAlwaysOnTop !== null) {
        try { mainWin()?.setAlwaysOnTop?.(previousAlwaysOnTop); } catch {}
      }
      passthrough = false;
      previousAlwaysOnTop = null;
    }
    portraitFitted = false;
    preFitBounds = null;
    if (passthroughKey && passthroughShortcutRegistered && globalShortcut?.unregister) {
      try { globalShortcut.unregister(passthroughKey); } catch {}
    }
    passthroughShortcutRegistered = false;
  }

  return {
    start,
    dispose,
    onWindowClosed,
    setOpacity,
    getOpacity,
    setMousePassthrough,
    toggleMousePassthrough: () => setMousePassthrough(!passthrough),
    getMousePassthrough,
    setMousePassthroughKey,
    setKeepAwake,
    fitPortraitWindow,
    restorePortraitWindow,
    getPortraitFit,
    clearPortraitFit,
  };
}

module.exports = {
  MIN_OPACITY,
  MAX_OPACITY,
  DEFAULT_PASSTHROUGH_KEY,
  normalizePassthroughKey,
  clampOpacity,
  computePortraitFitBounds,
  createDesktopUxController,
};
