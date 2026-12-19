// Keep the complete window inside the current display, including after unplugging a monitor.
function fitWindowBounds(mode, current, workArea, previous) {
  if (!['portrait', 'landscape'].includes(mode)) throw new Error('Invalid window layout');
  const height = Math.min(mode === 'portrait' ? (previous?.height || 940) : (previous?.height || 750), workArea.height);
  const width = Math.min(mode === 'portrait' ? (previous?.width || Math.min(620, Math.round(height * 0.74))) : (previous?.width || 1100), workArea.width);
  const origin = mode === 'landscape' && previous ? previous : {
    x: Math.round(current.x + (current.width - width) / 2),
    y: Math.round(current.y + (current.height - height) / 2),
  };
  return {
    x: Math.max(workArea.x, Math.min(origin.x, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(origin.y, workArea.y + workArea.height - height)),
    width, height,
  };
}
function fitImmersiveBounds(workArea, margin = 24) {
  const maxWidth = Math.min(workArea.width, Math.max(720, Math.min(1280, workArea.width - margin * 2)));
  const maxHeight = Math.min(workArea.height, Math.max(480, Math.min(780, workArea.height - margin * 2)));
  const sidebarWidth = maxWidth <= 760 ? 164 : maxWidth <= 1060 ? 190 : 214;
  const contentWidth = Math.min(Math.max(320, maxWidth - sidebarWidth), Math.round(maxHeight * 16 / 9));
  const contentHeight = Math.round(contentWidth * 9 / 16);
  const width = Math.min(maxWidth, contentWidth + sidebarWidth);
  const height = Math.min(maxHeight, contentHeight);
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
  };
}
// Window resizing changes available space, never the user's chosen text size.
function getWindowScale(value = 1) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(2, Math.max(0.5, value)) : 1;
}
function saveWindowZoom(store, direction) {
  if (!['in', 'out', 'reset'].includes(direction)) throw new Error('Invalid zoom direction');
  const settings = store.getSettings() || {};
  const current = getWindowScale(settings.ui_zoom);
  const next = direction === 'reset' ? 1 : Math.round((current + (direction === 'in' ? 0.1 : -0.1)) * 10) / 10;
  store.saveSettings({ ...settings, ui_zoom: getWindowScale(next) });
}
const validBounds = bounds => bounds && ['x', 'y', 'width', 'height'].every(key =>
  Number.isSafeInteger(bounds[key]) && Math.abs(bounds[key]) <= 2147483647)
  && bounds.width > 0 && bounds.height > 0;

function resolveScreenWorkArea(screen, bounds) {
  try {
    const matched = validBounds(bounds) ? screen?.getDisplayMatching?.(bounds)?.workArea : null;
    const area = matched || screen?.getPrimaryDisplay?.()?.workArea;
    if (area && Number.isFinite(area.width) && area.width > 0 && Number.isFinite(area.height) && area.height > 0) {
      return area;
    }
  } catch (_) {}
  return null;
}

function fitCreationWindowOptions(options, screen) {
  const area = resolveScreenWorkArea(screen, validBounds(options) ? options : null);
  if (!area) return options;
  const minWidth = Math.min(options.minWidth || 900, area.width);
  const minHeight = Math.min(options.minHeight || 620, area.height);
  const width = Math.max(minWidth, Math.min(options.width || 1100, area.width));
  const height = Math.max(minHeight, Math.min(options.height || 750, area.height));
  const next = { ...options, width, height, minWidth, minHeight };
  if (Number.isSafeInteger(options.x) && Number.isSafeInteger(options.y)) {
    next.x = Math.max(area.x, Math.min(options.x, area.x + area.width - width));
    next.y = Math.max(area.y, Math.min(options.y, area.y + area.height - height));
  }
  return next;
}

function syncWindowMinimumSize(win, screen, mode = 'landscape', clampBounds = false) {
  if (!win || win.isDestroyed?.() || win.isFullScreen?.() || win.isMinimized?.()) return;
  const bounds = win.getBounds?.();
  const area = resolveScreenWorkArea(screen, bounds);
  if (!area) return;
  const minWidth = Math.min(mode === 'portrait' ? 420 : 900, area.width);
  const minHeight = Math.min(mode === 'portrait' ? 560 : 620, area.height);
  win.setMinimumSize?.(minWidth, minHeight);
  if (!clampBounds || !validBounds(bounds) || win.isMaximized?.()) return;
  const width = Math.max(minWidth, Math.min(bounds.width, area.width));
  const height = Math.max(minHeight, Math.min(bounds.height, area.height));
  const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - width));
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  if (x !== bounds.x || y !== bounds.y || width !== bounds.width || height !== bounds.height) {
    win.setBounds?.({ x, y, width, height });
  }
}

function restoreMainWindowBounds(store, screen) {
  try {
    const saved = store.getSettings()?.main_window_state;
    if (!validBounds(saved?.bounds)) return {};
    const display = screen.getAllDisplays().find(item => item.id === saved.displayId) || screen.getPrimaryDisplay();
    if (!display) return {};
    const layout = ['portrait', 'landscape'].includes(saved.layout) ? saved.layout : 'landscape';
    const bounds = fitWindowBounds(layout, saved.bounds, display.workArea, {
      width: saved.bounds.width, height: saved.bounds.height,
      x: saved.bounds.x, y: saved.bounds.y,
    });
    return { layout, ...bounds,
      minWidth: Math.min(layout === 'portrait' ? 420 : 900, bounds.width),
      minHeight: Math.min(layout === 'portrait' ? 560 : 620, bounds.height),
    };
  } catch (_) { return {}; }
}

function rememberMainWindowBounds(win, { store, screen, isNormal, getLayout }) {
  let lastNormal = null;
  let enteringFullScreen = false;
  let persistTimer = null;
  const capture = () => {
    if (win.isDestroyed() || enteringFullScreen || !isNormal()
      || win.isFullScreen?.() || win.isMinimized?.() || win.isVisible?.() === false) return;
    // macOS emits intermediate resize events before maximize; its final normal bounds undo those frames.
    const layout = getLayout?.() || 'landscape';
    const maximized = win.isMaximized?.();
    // An immersive switch can leave the old portrait bounds behind the maximized window.
    if (maximized && lastNormal && lastNormal.layout !== layout) return;
    const bounds = maximized ? win.getNormalBounds?.() : win.getBounds?.();
    if (!validBounds(bounds)) return;
    const display = screen.getDisplayMatching(bounds);
    if (!Number.isSafeInteger(display.id)) return;
    lastNormal = {
      bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      displayId: display.id,
      layout,
    };
  };
  const persist = () => {
    if (!lastNormal) return;
    try {
      const settings = store.getSettings();
      if (JSON.stringify(settings.main_window_state) !== JSON.stringify(lastNormal)) {
        store.saveSettings({ ...settings, main_window_state: lastNormal });
      }
    } catch (_) { /* The store reports storage errors; window memory must not block closing. */ }
  };
  const schedulePersist = () => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      capture();
      persist();
    }, 500);
  };
  capture();
  win.on('move', () => { capture(); schedulePersist(); });
  win.on('resize', () => { capture(); schedulePersist(); });
  win.on('maximize', () => { capture(); schedulePersist(); });
  win.on('will-enter-full-screen', () => { capture(); enteringFullScreen = true; });
  win.on('leave-full-screen', () => { enteringFullScreen = false; capture(); schedulePersist(); });
  win.on('close', () => {
    clearTimeout(persistTimer);
    persistTimer = null;
    capture();
    persist();
  });
}

module.exports = {
  fitWindowBounds,
  fitImmersiveBounds,
  getWindowScale,
  saveWindowZoom,
  restoreMainWindowBounds,
  rememberMainWindowBounds,
  fitCreationWindowOptions,
  syncWindowMinimumSize,
};
