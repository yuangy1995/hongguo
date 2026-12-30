const PAUSE_MEDIA = `(() => {
  document.querySelectorAll('video, audio').forEach(media => media.pause());
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  return true;
})()`;

function createTrayController({
  Tray,
  Menu,
  nativeImage,
  platform = process.platform,
  appTitle = '红果短剧',
  getMainWindow,
  createWindow,
  stealth,
  bossKey,
  desktopUx,
  syncScale,
  getIconPath,
  getLanguage = () => 'zh-CN',
  onQuit,
}) {
  let tray = null;
  let enabled = false;
  let pauseOnHide = true;

  const label = (zhCN, en, zhTW, vi = en) => {
    const lang = getLanguage?.() || 'zh-CN';
    return lang === 'en' ? en : lang === 'zh-TW' ? zhTW : lang === 'vi' ? vi : zhCN;
  };

  function buildIcon() {
    if (!nativeImage || typeof getIconPath !== 'function') return null;
    try {
      const iconPath = getIconPath();
      if (!iconPath) return null;
      const img = nativeImage.createFromPath(iconPath);
      if (!img || img.isEmpty?.()) return null;
      const size = platform === 'darwin' ? 18 : 24;
      return typeof img.resize === 'function' ? img.resize({ width: size, height: size }) : img;
    } catch {
      return null;
    }
  }

  function showMainWindow() {
    if (bossKey?.hidden) bossKey.restore?.();
    if (stealth?.enabled) {
      stealth.setEnabled?.(false);
      syncScale?.();
    }
    let win = getMainWindow?.();
    if (!win || win.isDestroyed?.()) {
      createWindow?.();
      win = getMainWindow?.();
    }
    if (win && !win.isDestroyed?.()) {
      if (win.isMinimized?.()) win.restore?.();
      win.show?.();
      win.focus?.();
    }
    refreshMenu();
  }

  function toggleStealth() {
    if (bossKey?.hidden) bossKey.restore?.();
    let win = getMainWindow?.();
    if (!win || win.isDestroyed?.()) {
      createWindow?.();
      win = getMainWindow?.();
    }
    if (!win || win.isDestroyed?.()) return false;
    if (!stealth?.enabled && win.isFullScreen?.()) return false;
    if (!win.isVisible?.()) win.show?.();
    stealth?.setEnabled?.(!stealth.enabled);
    syncScale?.();
    refreshMenu();
    return true;
  }

  function toggleBossKey() {
    if (!bossKey) return false;
    const toggled = bossKey.toggle?.();
    refreshMenu();
    return !!toggled;
  }

  function buildMenuTemplate() {
    const stealthActive = stealth?.enabled === true;
    const bossHidden = bossKey?.hidden === true;
    const passthroughActive = desktopUx?.getMousePassthrough?.().enabled === true;
    return [
      { label: label('显示主窗口', 'Show Main Window', '顯示主視窗', 'Hiện cửa sổ chính'), click: showMainWindow },
      ...(passthroughActive ? [
        { label: label('取消鼠标穿透', 'Disable Click-Through', '取消滑鼠穿透', 'Tắt bấm xuyên qua'), click: () => { desktopUx.setMousePassthrough(false); refreshMenu(); } },
      ] : []),
      { type: 'separator' },
      {
        label: stealthActive
          ? label('退出隐身小窗', 'Exit Mini Window', '離開隱身小窗', 'Thoát cửa sổ ẩn')
          : label('进入隐身小窗', 'Enter Mini Window', '進入隱身小窗', 'Vào cửa sổ ẩn'),
        click: toggleStealth,
      },
      {
        label: bossHidden
          ? label('恢复老板键隐身', 'Restore from Boss Key', '恢復老闆鍵隱身', 'Khôi phục từ phím ông chủ')
          : label('老板键一键隐身', 'Boss Key Hide', '老闆鍵一鍵隱身', 'Ẩn nhanh bằng phím ông chủ'),
        click: toggleBossKey,
      },
      { type: 'separator' },
      {
        label: label(`退出${appTitle}`, 'Quit Hongguo Drama', '退出紅果短劇', 'Thoát Hồng Quả'),
        click: () => onQuit?.(),
      },
    ];
  }

  function refreshMenu() {
    if (!tray || tray.isDestroyed?.()) return false;
    try {
      tray.setToolTip?.(label(appTitle, 'Hongguo Drama', '紅果短劇', 'Hồng Quả'));
      if (Menu?.buildFromTemplate) {
        tray.setContextMenu?.(Menu.buildFromTemplate(buildMenuTemplate()));
      }
      return true;
    } catch {
      return false;
    }
  }

  function updateIcon() {
    if (!tray || tray.isDestroyed?.()) return false;
    const icon = buildIcon();
    if (!icon) return false;
    try {
      tray.setImage?.(icon);
      return true;
    } catch {
      return false;
    }
  }

  function dispose() {
    enabled = false;
    if (tray) {
      try { if (!tray.isDestroyed?.()) tray.destroy?.(); } catch { /* ignore destroy error */ }
      tray = null;
    }
  }

  function setEnabled(nextEnabled, options = {}) {
    pauseOnHide = options.pauseOnHide !== false;
    const want = nextEnabled === true;
    if (!want) {
      dispose();
      return false;
    }
    enabled = true;
    if (!tray || tray.isDestroyed?.()) {
      if (typeof Tray !== 'function') {
        enabled = false;
        return false;
      }
      const icon = buildIcon();
      if (!icon) {
        enabled = false;
        return false;
      }
      try {
        tray = new Tray(icon);
        if (platform !== 'darwin') {
          tray.on?.('click', showMainWindow);
        }
        tray.on?.('double-click', showMainWindow);
      } catch {
        tray = null;
        enabled = false;
        return false;
      }
    }
    refreshMenu();
    return true;
  }

  function hideWindowToTray(win) {
    if (!enabled || !tray || tray.isDestroyed?.() || !win || win.isDestroyed?.()) return false;
    if (pauseOnHide) {
      const contents = win.webContents;
      if (contents && !contents.isDestroyed?.()) {
        try { contents.send?.('tray-window-hidden', {}); } catch { /* ignore */ }
        try { Promise.resolve(contents.executeJavaScript?.(PAUSE_MEDIA)).catch(() => {}); } catch { /* ignore */ }
      }
    }
    win.hide?.();
    refreshMenu();
    return true;
  }

  return {
    setEnabled,
    updateIcon,
    refreshMenu,
    showMainWindow,
    toggleStealth,
    toggleBossKey,
    hideWindowToTray,
    dispose,
    isActive: () => Boolean(enabled && tray && !tray.isDestroyed?.()),
    get pauseOnHide() { return pauseOnHide; },
  };
}

module.exports = { createTrayController, PAUSE_MEDIA };
