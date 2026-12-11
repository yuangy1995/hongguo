const test = require('node:test');
const assert = require('node:assert/strict');
const { createTrayController } = require('./tray-controller');

function createHarness(platform = 'win32') {
  let createdTrays = [];
  let windowVisible = true;
  let windowMinimized = false;
  let focused = 0;
  let quitCalled = 0;
  let scaleSynced = 0;
  const sentEvents = [];
  const executedScripts = [];
  let lang = 'zh-CN';

  const stealth = {
    enabled: false,
    setEnabled(next) { this.enabled = next === true; },
  };
  const bossKey = {
    hidden: false,
    toggle() { this.hidden = !this.hidden; return true; },
    restore() { if (!this.hidden) return false; this.hidden = false; return true; },
  };
  const mainWindow = {
    isDestroyed: () => false,
    isVisible: () => windowVisible,
    isMinimized: () => windowMinimized,
    isFullScreen: () => false,
    show() { windowVisible = true; },
    hide() { windowVisible = false; },
    restore() { windowMinimized = false; },
    focus() { focused += 1; },
    webContents: {
      isDestroyed: () => false,
      send(ch, payload) { sentEvents.push({ ch, payload }); },
      executeJavaScript(code) { executedScripts.push(code); return Promise.resolve(true); },
    },
  };

  class FakeTray {
    constructor(icon) {
      this.icon = icon;
      this.destroyed = false;
      this.tooltip = '';
      this.menu = null;
      this.listeners = new Map();
      createdTrays.push(this);
    }
    isDestroyed() { return this.destroyed; }
    setToolTip(tip) { this.tooltip = tip; }
    setImage(img) { this.icon = img; }
    setContextMenu(menu) { this.menu = menu; }
    on(event, fn) { this.listeners.set(event, fn); }
    destroy() { this.destroyed = true; }
  }

  const nativeImage = {
    createFromPath: p => ({
      path: p,
      isEmpty: () => !p,
      resize: dims => ({ path: p, dims, isEmpty: () => false }),
    }),
  };
  const Menu = {
    buildFromTemplate: template => ({ template }),
  };

  const controller = createTrayController({
    Tray: FakeTray,
    Menu,
    nativeImage,
    platform,
    getMainWindow: () => mainWindow,
    stealth,
    bossKey,
    syncScale: () => { scaleSynced += 1; },
    getIconPath: () => '/mock/ruby-glass.png',
    getLanguage: () => lang,
    onQuit: () => { quitCalled += 1; },
  });

  return {
    controller,
    createdTrays,
    stealth,
    bossKey,
    mainWindow,
    sentEvents,
    executedScripts,
    setLang: next => { lang = next; },
    state: () => ({ windowVisible, windowMinimized, focused, quitCalled, scaleSynced }),
  };
}

test('tray controller enables, hides window pausing media, restores via click, and integrates stealth/boss-key', () => {
  const h = createHarness('win32');
  assert.equal(h.controller.isActive(), false);

  assert.equal(h.controller.setEnabled(true, { pauseOnHide: true }), true);
  assert.equal(h.controller.isActive(), true);
  assert.equal(h.createdTrays.length, 1);
  assert.deepEqual(h.createdTrays[0].icon.dims, { width: 24, height: 24 });

  // Hide to tray pauses media and sends tray-window-hidden
  assert.equal(h.controller.hideWindowToTray(h.mainWindow), true);
  assert.equal(h.state().windowVisible, false);
  assert.equal(h.sentEvents.length, 1);
  assert.equal(h.sentEvents[0].ch, 'tray-window-hidden');
  assert.equal(h.executedScripts.length, 1);

  // Clicking tray restores and focuses window
  h.createdTrays[0].listeners.get('click')();
  assert.equal(h.state().windowVisible, true);
  assert.equal(h.state().focused, 1);

  // Stealth & Boss-key menu items toggle and refresh labels
  const findMenu = text => h.createdTrays[0].menu.template.find(item => item.label === text);
  findMenu('进入隐身小窗').click();
  assert.equal(h.stealth.enabled, true);
  assert.ok(findMenu('退出隐身小窗'));

  findMenu('老板键一键隐身').click();
  assert.equal(h.bossKey.hidden, true);
  assert.ok(findMenu('恢复老板键隐身'));

  // Clicking Show Main Window exits both bossKey and stealth
  findMenu('显示主窗口').click();
  assert.equal(h.bossKey.hidden, false);
  assert.equal(h.stealth.enabled, false);
  assert.ok(h.state().scaleSynced >= 2);

  // Language refresh updates menu labels to English
  h.setLang('en');
  h.controller.refreshMenu();
  assert.ok(findMenu('Show Main Window'));
  assert.ok(findMenu('Quit Hongguo Drama'));
  findMenu('Quit Hongguo Drama').click();
  assert.equal(h.state().quitCalled, 1);

  // Disabling disposes tray
  assert.equal(h.controller.setEnabled(false), false);
  assert.equal(h.controller.isActive(), false);
  assert.equal(h.createdTrays[0].destroyed, true);
});

test('tray hide respects pauseOnHide=false and macOS uses 18x18 icon without single-click hijack', () => {
  const h = createHarness('darwin');
  h.controller.setEnabled(true, { pauseOnHide: false });
  assert.deepEqual(h.createdTrays[0].icon.dims, { width: 18, height: 18 });
  assert.equal(h.createdTrays[0].listeners.has('click'), false);
  assert.equal(h.createdTrays[0].listeners.has('double-click'), true);

  assert.equal(h.controller.hideWindowToTray(h.mainWindow), true);
  assert.equal(h.state().windowVisible, false);
  assert.equal(h.sentEvents.length, 0);
  assert.equal(h.executedScripts.length, 0);
});
