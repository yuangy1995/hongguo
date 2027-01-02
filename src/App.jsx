import { t, useLanguage } from './i18n';
// 红果短剧：版本及发行状态见 package.json 和 docs/release-6.4.md。
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { Download, Settings, Play, Home, Clock, Moon, Sun, Sparkles, Activity, Bell } from './components/icons';
import DownloadManager from './components/DownloadManager';
import SettingsPage from './components/Settings';
import DiagnosticsSettings from './components/DiagnosticsSettings';
import Player from './components/Player';
import Browse from './components/Browse';
import PageMenu from './components/PageMenu';
import LibraryPage from './components/LibraryPage';
import { initializeTheme } from './theme';
import { SIDEBAR_VISIBILITY_EVENT, readHiddenSidebarItems, resolveInitialPage } from './sidebarModules.mjs';
import { getAppIcon, getAppIconOption, setLocalAppIcon, subscribeAppIcon } from './appIcons';
import useStealthWindow from './components/useStealthWindow';
import './components/StealthWindow.css';
import AppUpdateNotice from './components/AppUpdateNotice';
import ImmersiveFeed from './components/ImmersiveFeed';
import { AccountSidebar } from './components/AccountManagement';
import useAccountLibrary from './components/useAccountLibrary';
import * as downloadCompletionModel from './components/downloadCompletionModel.mjs';

const POST_DOWNLOAD_COUNTDOWN_SECONDS = downloadCompletionModel.POST_DOWNLOAD_COUNTDOWN_SECONDS || 10;
const normalizePostDownloadAction = (...args) => (typeof downloadCompletionModel.normalizePostDownloadAction === 'function' ? downloadCompletionModel.normalizePostDownloadAction(...args) : 'none');
const extractActiveDownloadCount = (...args) => (typeof downloadCompletionModel.extractActiveDownloadCount === 'function' ? downloadCompletionModel.extractActiveDownloadCount(...args) : null);
const extractRetryingDownloadCount = (...args) => (typeof downloadCompletionModel.extractRetryingDownloadCount === 'function' ? downloadCompletionModel.extractRetryingDownloadCount(...args) : 0);
const countActiveFromTaskList = (...args) => (typeof downloadCompletionModel.countActiveFromTaskList === 'function' ? downloadCompletionModel.countActiveFromTaskList(...args) : 0);
const countRetryingFromTaskList = (...args) => (typeof downloadCompletionModel.countRetryingFromTaskList === 'function' ? downloadCompletionModel.countRetryingFromTaskList(...args) : 0);
const formatDownloadBadgeCount = (...args) => (typeof downloadCompletionModel.formatDownloadBadgeCount === 'function' ? downloadCompletionModel.formatDownloadBadgeCount(...args) : '');
const createCompletionBatchState = () => (typeof downloadCompletionModel.createCompletionBatchState === 'function'
  ? downloadCompletionModel.createCompletionBatchState()
  : { batchActive: false, completedInBatch: 0, inFlightCount: 0, retryingCount: 0, lastEndedByStop: false });
const reduceCompletionBatch = (...args) => (typeof downloadCompletionModel.reduceCompletionBatch === 'function'
  ? downloadCompletionModel.reduceCompletionBatch(...args)
  : { state: args[0] || createCompletionBatchState(), shouldTrigger: false, cancelCountdown: false });
const playDownloadCompletionChime = (...args) => (typeof downloadCompletionModel.playDownloadCompletionChime === 'function'
  ? downloadCompletionModel.playDownloadCompletionChime(...args)
  : false);

const MENU = [
  { id: 'browse', label: '发现短剧', icon: Home },
  { id: 'immersive', label: '沉浸刷剧', icon: Sparkles },
  { id: 'player', label: '播放器', icon: Play },
  { id: 'history', label: '追剧与记录', icon: Clock },
  { id: 'manager', label: '下载管理', icon: Download },
  { id: 'diagnostics', label: '播放诊断', icon: Activity },
  { id: 'settings', label: '设置', icon: Settings },
];

export default function App({ platformPages = {} }) {
  useLanguage();
  const accountLibrary = useAccountLibrary();
  const { stealthMode, toggleStealth, stealthError } = useStealthWindow();
  const [wakeRegionFocus, setWakeRegionFocus] = useState(0);
  const [wakeSettingsOpening, setWakeSettingsOpening] = useState(false);
  useLayoutEffect(() => initializeTheme(), []);
  const [layout, setLayout] = useState('landscape');
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [actionsHidden, setActionsHidden] = useState(false);
  const [borderless, setBorderless] = useState(false);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const [lightsOffEnabled, setLightsOffEnabled] = useState(false);
  const [lightsDimmed, setLightsDimmed] = useState(false);
  const [lightsButtonSettled, setLightsButtonSettled] = useState(false);
  const [deviceProfile, setDeviceProfile] = useState(null);
  const [deviceRotating, setDeviceRotating] = useState(false);
  const layoutLock = useRef(false);
  const [hiddenSidebarItems, setHiddenSidebarItems] = useState(() => readHiddenSidebarItems());
  useEffect(() => {
    const sync = () => setHiddenSidebarItems(readHiddenSidebarItems());
    window.addEventListener?.(SIDEBAR_VISIBILITY_EVENT, sync);
    window.addEventListener?.('storage', sync);
    return () => {
      window.removeEventListener?.(SIDEBAR_VISIBILITY_EVENT, sync);
      window.removeEventListener?.('storage', sync);
    };
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return window.localStorage.getItem('hongguo:sidebar-collapsed:v1') === '1'; }
    catch { return false; }
  });
  useEffect(() => {
    if (hiddenSidebarItems.has('collapse') && sidebarCollapsed) {
      setSidebarCollapsed(false);
      try { window.localStorage.setItem('hongguo:sidebar-collapsed:v1', '0'); } catch {}
    }
  }, [hiddenSidebarItems, sidebarCollapsed]);
  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed(!sidebarCollapsed);
    try { window.localStorage.setItem('hongguo:sidebar-collapsed:v1', sidebarCollapsed ? '0' : '1'); } catch {}
  };
  const [page, setPage] = useState(() => resolveInitialPage(hiddenSidebarItems));
  const [immersiveStage, setImmersiveStage] = useState(false);
  const pageRef = useRef(page);
  const calendarRequest = useRef(0);
  const calendarOpeningRef = useRef(false);
  const [calendarOpening, setCalendarOpening] = useState('');
  const [libraryTabRequest, setLibraryTabRequest] = useState(null);
  const [visited, setVisited] = useState(() => [page]);
  const [storageError, setStorageError] = useState('');
  const [storageErrorRetryable, setStorageErrorRetryable] = useState(false);
  const [storageRetrying, setStorageRetrying] = useState(false);
  const [settingsSectionFocus, setSettingsSectionFocus] = useState(null);
  const [incomingStrategyDraft, setIncomingStrategyDraft] = useState(null);
  const [appInfo, setAppInfo] = useState(null); // { version, brand, appName }
  const [appIconId, setAppIconId] = useState(getAppIcon);
  const currentAppIcon = getAppIconOption(appIconId);
  const [playerMounted, setPlayerMounted] = useState(page === 'player');
  const [playerWindowFill, setPlayerWindowFill] = useState(false);
  const [activeDownloadCount, setActiveDownloadCount] = useState(0);
  const [postDownloadAction, setPostDownloadActionState] = useState('none');
  const postDownloadActionRef = useRef('none');
  postDownloadActionRef.current = postDownloadAction;
  const [postDownloadCountdown, setPostDownloadCountdown] = useState(null);
  const [postDownloadNotice, setPostDownloadNotice] = useState('');
  const completionBatchRef = useRef(createCompletionBatchState());
  const setPostDownloadAction = useCallback((next) => {
    const normalized = normalizePostDownloadAction(next);
    postDownloadActionRef.current = normalized;
    setPostDownloadActionState(normalized);
    if (normalized === 'none' || normalized === 'chime') {
      setPostDownloadCountdown(null);
    }
  }, []);
  const triggerPostDownloadAction = useCallback(() => {
    const action = postDownloadActionRef.current;
    if (action === 'chime' || action === 'chime_quit') {
      playDownloadCompletionChime();
    }
    if (action === 'quit' || action === 'chime_quit') {
      setPostDownloadNotice('');
      setPostDownloadCountdown(POST_DOWNLOAD_COUNTDOWN_SECONDS);
    } else if (action === 'chime') {
      setPostDownloadNotice('本批次下载已全部完成。');
    }
  }, []);
  const cancelPostDownloadCountdown = useCallback(() => {
    setPostDownloadCountdown(null);
    setPostDownloadNotice('已取消自动关闭程序。');
  }, []);
  const executePostDownloadQuit = useCallback(async () => {
    setPostDownloadCountdown(null);
    try {
      const res = await window.electronAPI?.quitAppAfterDownloads?.();
      if (res && res.success === false) {
        setPostDownloadNotice(res.error || '当前仍有下载、自动重试或合并任务在进行，已取消自动关闭');
      }
    } catch (error) {
      setPostDownloadNotice(error?.message || '无法自动关闭程序，请手动退出');
    }
  }, []);
  useEffect(() => {
    let cancelled = false;
    let syncTimer = null;
    const applyCount = (count, extra = {}) => {
      if (cancelled) return;
      const normalized = Math.max(0, Math.floor(Number(count) || 0));
      const retryingCount = Math.max(0, Math.floor(Number(extra.retryingCount) || 0));
      setActiveDownloadCount(normalized);
      const step = reduceCompletionBatch(completionBatchRef.current, {
        type: 'sync',
        inFlightCount: normalized,
        retryingCount,
        manualPause: Boolean(extra.manualPause),
      });
      completionBatchRef.current = step.state;
      if (step.cancelCountdown) setPostDownloadCountdown(null);
      if (step.shouldTrigger) triggerPostDownloadAction();
    };
    const fetchActiveCount = async (extra = {}) => {
      try {
        const q = await window.electronAPI?.getQueueStatus?.();
        const fromQueue = extractActiveDownloadCount(q);
        if (fromQueue !== null) {
          applyCount(fromQueue, { ...extra, retryingCount: extractRetryingDownloadCount(q) });
          return;
        }
        const list = await window.electronAPI?.getDownloadTasks?.({ verifyFiles: false });
        if (Array.isArray(list)) {
          applyCount(countActiveFromTaskList(list), { ...extra, retryingCount: countRetryingFromTaskList(list) });
        }
      } catch {}
    };
    const scheduleSync = (extra = {}) => {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncTimer = null;
        void fetchActiveCount(extra);
      }, 120);
    };
    void fetchActiveCount();
    const cleanups = [
      window.electronAPI?.onDownloadQueueChanged?.((payload) => {
        const direct = extractActiveDownloadCount(payload);
        if (direct !== null) {
          if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
          applyCount(direct, {
            manualPause: Boolean(payload?.manualPause),
            retryingCount: extractRetryingDownloadCount(payload),
          });
        } else {
          scheduleSync({ manualPause: Boolean(payload?.manualPause) });
        }
      }),
      window.electronAPI?.onDownloadTaskAdded?.(() => {
        setPostDownloadCountdown(null);
        scheduleSync();
      }),
      window.electronAPI?.onDownloadCompleted?.(() => {
        const step = reduceCompletionBatch(completionBatchRef.current, { type: 'completed' });
        completionBatchRef.current = step.state;
        scheduleSync();
      }),
      window.electronAPI?.onDownloadStopped?.(() => {
        const step = reduceCompletionBatch(completionBatchRef.current, { type: 'stopped' });
        completionBatchRef.current = step.state;
        scheduleSync();
      }),
      window.electronAPI?.onDownloadFailed?.((payload) => {
        const step = reduceCompletionBatch(completionBatchRef.current, {
          type: 'failed',
          willRetry: Boolean(payload?.retryAt),
        });
        completionBatchRef.current = step.state;
        if (step.cancelCountdown) setPostDownloadCountdown(null);
        scheduleSync();
      }),
    ].filter(Boolean);
    return () => {
      cancelled = true;
      if (syncTimer) clearTimeout(syncTimer);
      cleanups.forEach(off => off());
    };
  }, [triggerPostDownloadAction]);
  useEffect(() => {
    if (postDownloadCountdown === null) return undefined;
    if (postDownloadCountdown <= 0) {
      void executePostDownloadQuit();
      return undefined;
    }
    const timer = setTimeout(() => {
      setPostDownloadCountdown(prev => (typeof prev === 'number' ? prev - 1 : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [postDownloadCountdown, executePostDownloadQuit]);
  useEffect(() => {
    if (!postDownloadNotice) return undefined;
    const timer = setTimeout(() => setPostDownloadNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [postDownloadNotice]);
  const downloadBadgeText = formatDownloadBadgeCount(activeDownloadCount);
  const accountCheckpoint = useRef(null);
  const captureAccountCheckpoint = useCallback((freeze = false) => accountCheckpoint.current?.(freeze), []);
  useEffect(() => window.electronAPI.onCaptureAccountCheckpoint?.(() => captureAccountCheckpoint(true)), [captureAccountCheckpoint]);
  const floatingPlayer = useRef(false);
  const setFloatingPlayer = useCallback(value => { floatingPlayer.current = value; }, []);
  const [playerTarget, setPlayerTarget] = useState(null); // 浏览页点播 -> 播放页选中
  const [browseSearchRequest, setBrowseSearchRequest] = useState(null);
  const rememberPlayerSeries = useCallback((seriesId) => {
    // 保留命令时间戳避免重复初始化；重新挂载时只按当前系列的最新断点恢复。
    setPlayerTarget(target => ({ seriesId, resume: true, autoplay: false, ts: target?.ts }));
  }, []);

  useEffect(() => {
    window.electronAPI.getWindowLayout?.().then(setLayout);
    const offLayout = window.electronAPI.onWindowLayoutChanged?.(mode => {
      if (mode === 'portrait' || mode === 'landscape') setLayout(mode);
    });
    window.electronAPI.getAlwaysOnTop?.().then(setAlwaysOnTop);
    window.electronAPI.getAppInfo().then((info) => {
      setAppInfo(info);
    });
    window.electronAPI.getSettings?.().then((settings) => {
      if (settings?.app_icon) setLocalAppIcon(settings.app_icon);
      if (settings) setLightsOffEnabled(settings.lights_off_mode === true);
    }).catch(() => {});
    const unsubLocal = subscribeAppIcon(setAppIconId);
    const unsubMain = window.electronAPI.onAppIconChanged?.((iconId) => {
      setLocalAppIcon(iconId);
    });
    window.electronAPI.getDeviceFingerprint?.().then((state) => {
      if (state?.success && state.profile) setDeviceProfile(state.profile);
    }).catch(() => {});
    const unsubDevice = window.electronAPI.onDeviceFingerprintChanged?.((state) => {
      if (state?.profile) setDeviceProfile(state.profile);
    });
    return () => {
      unsubLocal();
      unsubMain?.();
      unsubDevice?.();
      if (typeof offLayout === 'function') offLayout();
    };
  }, []);

  useEffect(() => {
    if (page !== 'immersive') return undefined;
    let cancelled = false;
    window.electronAPI.setWindowLayout?.('immersive')
      .then(result => { if (!cancelled && result?.success) setLayout(result.mode || 'landscape'); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [page]);

  useEffect(() => {
    if (typeof window.addEventListener !== 'function') return undefined;
    const sync = (event) => {
      const s = event?.detail;
      if (!s || !Object.hasOwn(s, 'lights_off_mode')) return;
      setLightsOffEnabled(s.lights_off_mode === true);
    };
    window.addEventListener('hongguo-playback-settings', sync);
    return () => window.removeEventListener?.('hongguo-playback-settings', sync);
  }, []);

  useEffect(() => {
    if (page !== 'player' || !lightsOffEnabled || stealthMode) setLightsDimmed(false);
  }, [page, lightsOffEnabled, stealthMode]);

  useEffect(() => {
    if (!lightsDimmed) {
      setLightsButtonSettled(false);
      return undefined;
    }
    setLightsButtonSettled(false);
    const timer = setTimeout(() => setLightsButtonSettled(true), 1000);
    return () => clearTimeout(timer);
  }, [lightsDimmed]);

  const toggleLightsDimmed = useCallback((nextValue) => {
    setLightsDimmed(prev => (typeof nextValue === 'boolean' ? nextValue : !prev));
  }, []);

  useEffect(() => window.electronAPI.onStorageError?.((data) => {
    setStorageError(data === null ? '' : data?.error || '数据保存失败，请检查磁盘空间和目录权限后重试。');
    setStorageErrorRetryable(Boolean(data && data.retryable));
    if (data === null) setStorageRetrying(false);
  }), []);

  const handleRetrySaveStore = async () => {
    if (storageRetrying) return;
    setStorageRetrying(true);
    try {
      const result = await window.electronAPI.retrySaveStore?.();
      if (result?.success) {
        setStorageError('');
        setStorageErrorRetryable(false);
      } else if (result && result.success === false && result.error) {
        setStorageError(result.error);
      }
    } catch (error) {
      setStorageError(error?.message || '数据保存失败，请检查磁盘空间和目录权限后重试。');
    } finally {
      setStorageRetrying(false);
    }
  };

  const navigate = useCallback((nextPage) => {
    const mappedPage = nextPage === 'calendar'
      ? 'history'
      : (nextPage === 'download' || nextPage === 'new-dramas')
        ? 'browse'
        : nextPage;
    if (nextPage === 'calendar') setLibraryTabRequest({ id: 'favorites', ts: Date.now() });
    if (nextPage === 'download') setBrowseSearchRequest({ tab: 'search', ts: Date.now() });
    if (nextPage === 'new-dramas') setBrowseSearchRequest({ tab: 'new-dramas', ts: Date.now() });
    if (mappedPage !== pageRef.current) {
      calendarRequest.current++;
      calendarOpeningRef.current = false;
      setCalendarOpening('');
      pageRef.current = mappedPage;
    }
    if (mappedPage === 'immersive') setPlayerMounted(false);
    if (mappedPage === 'player') setPlayerMounted(true);
    setVisited((pages) => pages.includes(mappedPage) ? pages : [...pages, mappedPage]);
    setPage(mappedPage);
  }, []);

  const openSettingsSection = useCallback((section) => {
    if (section) setSettingsSectionFocus({ section, ts: Date.now() });
    navigate('settings');
  }, [navigate]);

  // 主进程发来的导航指令（例如浏览页点「立即播放」）
  useEffect(() => {
    if (!window.electronAPI.onNavigate) return undefined;
    return window.electronAPI.onNavigate((data) => {
      if (!data || !data.page) return;
      if (data.page === 'player' && pageRef.current === 'immersive') {
        setPlayerTarget({ ...data.payload, ts: Date.now() });
        return;
      }
      if (data.page === 'settings' && data.payload?.section) {
        setSettingsSectionFocus({ section: data.payload.section, ts: Date.now() });
      } else if (data.payload) {
        setPlayerTarget({ ...data.payload, ts: Date.now() });
      }
      navigate(data.page);
    });
  }, [navigate]);

  // 监听 hongguo-drama://import-strategy 深链导入草稿，自动跳转到设置「来源与网络」并弹出导入确认
  useEffect(() => {
    let active = true;
    const handleStrategyDraft = (draft) => {
      if (!active || !draft) return;
      setIncomingStrategyDraft({ draft, ts: Date.now() });
      setSettingsSectionFocus({ section: 'network', ts: Date.now() });
      navigate('settings');
    };
    const unsubscribe = window.electronAPI.onStrategyDraftReceived?.(handleStrategyDraft);
    window.electronAPI.strategyGetPendingDraft?.().then((res) => {
      if (active && res?.success && res.draft) handleStrategyDraft(res.draft);
    }).catch(() => {});
    return () => { active = false; unsubscribe?.(); };
  }, [navigate]);

  const renderPage = (id) => {
    switch (id) {
      case 'download':
      case 'new-dramas':
      case 'browse':
        return <Browse active={page === 'browse'} onNavigate={navigate} searchRequest={browseSearchRequest} accountLibrary={accountLibrary} />;
      case 'player':
        return playerMounted ? <Player portrait={layout === 'portrait'} episodesOpen={episodesOpen} setEpisodesOpen={setEpisodesOpen} actionsHidden={actionsHidden || (borderless && layout === 'portrait')} active={page === id} target={playerTarget} onSeriesSelected={rememberPlayerSeries} onFloatingChange={setFloatingPlayer} onWindowFillChange={setPlayerWindowFill} onNavigate={navigate} accountCheckpointRef={accountCheckpoint} accountLibrary={accountLibrary} lightsOffEnabled={lightsOffEnabled} lightsDimmed={lightsDimmed} onToggleLightsOff={toggleLightsDimmed} /> : null;
      case 'immersive':
        return <ImmersiveFeed active={page === id} target={playerTarget} onNavigate={navigate}
          accountLibrary={accountLibrary} accountCheckpointRef={accountCheckpoint}
          onStageChange={setImmersiveStage}
          onTargetChange={payload => {
            if (pageRef.current === 'immersive') setPlayerTarget(payload ? { ...payload, autoplay: true, ts: Date.now() } : null);
          }} />;
      case 'calendar':
      case 'history':
        return <LibraryPage active={page === 'history'} onNavigate={navigate} accountLibrary={accountLibrary}
          opening={calendarOpening} requestedTab={libraryTabRequest} onPlay={async ({ seriesId, episodeId }) => {
            if (pageRef.current !== 'history' || calendarOpeningRef.current) return;
            const version = ++calendarRequest.current;
            calendarOpeningRef.current = true;
            setCalendarOpening(seriesId);
            try {
              const payload = episodeId ? { seriesId, episodeId } : { seriesId, resume: true };
              let result = await window.electronAPI.playSeries(payload);
              if (version !== calendarRequest.current) return;
              if (!result?.success && ['SERIES_NOT_FOUND', 'EPISODE_NOT_FOUND'].includes(result?.code)) {
                const resolved = await window.electronAPI.searchResolve(seriesId);
                if (version !== calendarRequest.current) return;
                if (!resolved?.success) throw new Error(resolved?.error || '加载剧集失败，请重试');
                result = await window.electronAPI.playSeries(payload);
              }
              if (!result?.success) throw new Error(result?.error || '打开播放失败，请重试');
            } catch (error) {
              if (version === calendarRequest.current) setStorageError(error.message);
            } finally {
              if (version === calendarRequest.current) { calendarOpeningRef.current = false; setCalendarOpening(''); }
            }
          }} />;
      case 'manager':
        return <DownloadManager
          active={page === id}
          onNavigate={navigate}
          postDownloadAction={postDownloadAction}
          onPostDownloadActionChange={setPostDownloadAction}
          onPreviewCompletionChime={() => playDownloadCompletionChime()}
        />;
      case 'diagnostics':
        return <DiagnosticsSettings standalone onOpenStrategyCenter={() => openSettingsSection('network')} />;
      case 'settings':
        if (platformPages.settings) return React.createElement(platformPages.settings, { active: page === id, appInfo });
        return <><SettingsPage
          active={page === id}
          preview={appInfo?.preview}
          configNote={appInfo?.configNote}
          wakeRegionFocus={wakeRegionFocus}
          sectionFocus={settingsSectionFocus}
          incomingStrategyDraft={incomingStrategyDraft}
          onConsumeIncomingDraft={() => setIncomingStrategyDraft(null)}
          onNavigate={navigate}
        />
          {(layout === 'portrait' || sidebarCollapsed) && page === id && <AccountSidebar onCheckpoint={captureAccountCheckpoint} />}</>;
      default:
        return <Browse active={page === 'browse'} onNavigate={navigate} searchRequest={browseSearchRequest} accountLibrary={accountLibrary} />;
    }
  };

  const toggleLayout = async () => {
    if (layoutLock.current) return;
    layoutLock.current = true;
    setLayoutBusy(true);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      const mode = layout === 'portrait' ? 'landscape' : 'portrait';
      const result = await window.electronAPI.setWindowLayout(mode);
      if (!result.success) throw new Error(result.error);
      setLayout(result.mode);
    } catch (error) {
      setStorageError(error.message || '切换失败，请重试。');
    } finally {
      layoutLock.current = false;
      setLayoutBusy(false);
    }
  };

  const isMac = appInfo?.platform === 'darwin' || (!appInfo?.platform && /Mac/.test(navigator.platform));
  const hideWindowButtons = !stealthMode && (
    (page === 'immersive' && immersiveStage)
    || (page === 'player' && layout !== 'portrait' && playerWindowFill)
  );
  const windowButtonsHiddenRef = useRef(false);
  useEffect(() => {
    if (!isMac || typeof window.electronAPI.setWindowButtonsVisible !== 'function') return undefined;
    if (hideWindowButtons === windowButtonsHiddenRef.current) return undefined;
    windowButtonsHiddenRef.current = hideWindowButtons;
    window.electronAPI.setWindowButtonsVisible(!hideWindowButtons).catch(() => {});
    return () => {
      if (windowButtonsHiddenRef.current) {
        windowButtonsHiddenRef.current = false;
        window.electronAPI.setWindowButtonsVisible(true).catch(() => {});
      }
    };
  }, [hideWindowButtons, isMac]);
  const currentPage = MENU.find((item) => item.id === page);
  const visibleMenu = MENU.filter(item => !hiddenSidebarItems.has(item.id));
  const versionLabel = appInfo?.version;

  return (
    <div className={`app-layout desktop-mist ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${stealthMode ? 'stealth-mode' : ''} ${isMac ? 'platform-mac' : ''} ${page === 'immersive' ? 'immersive-page' : ''} layout-${layout} ${page === 'player' ? 'player-focused' : ''} ${borderless && page === 'player' && layout === 'portrait' ? 'player-borderless' : ''}`}>
      <aside className="sidebar" aria-label={t("主导航")}>
        <div className="sidebar-window-drag" aria-hidden="true" />
        <div className="sidebar-brand" title={t(appInfo?.appName || '红果短剧')}>
          <div className="logo logo-custom"><img className="logo-img" src={currentAppIcon.src} alt="" draggable="false" /></div>
          <div className="sidebar-brand-copy"><div className="brand-text">{t(appInfo?.appName || '红果短剧')}</div></div>
        </div>
        <nav className="sidebar-menu">
          <div className="sidebar-group-label">{t("内容")}</div>
          {visibleMenu.filter((item) => item.id !== 'settings').map((item) => {
            const Icon = item.icon;
            const badgeText = item.id === 'manager' ? downloadBadgeText : '';
            const accessibleLabel = badgeText ? t('{0}（{1} 项进行中）', [t(item.label), badgeText]) : t(item.label);
            return (
              <button key={item.id} className={`sidebar-item ${page === item.id ? 'active' : ''}`}
                title={accessibleLabel} aria-label={accessibleLabel}
                aria-current={page === item.id ? 'page' : undefined} onClick={() => navigate(item.id)}>
                <span className="sidebar-item-icon">
                  <Icon size={19} />
                  {badgeText && <i className="sidebar-icon-badge" aria-hidden="true">{badgeText}</i>}
                </span>
                <span className="sidebar-item-label">{t(item.label)}</span>
                {badgeText && <span className="sidebar-badge" aria-hidden="true">{badgeText}</span>}
              </button>
            );
          })}
          {!hiddenSidebarItems.has('collapse') && (
            <button
              type="button"
              className="sidebar-item sidebar-collapse-toggle"
              title={t(sidebarCollapsed ? '展开菜单' : '收起菜单')}
              aria-label={t(sidebarCollapsed ? '展开菜单' : '收起菜单')}
              aria-expanded={!sidebarCollapsed}
              onClick={toggleSidebarCollapsed}
            >
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <line x1="9" y1="4" x2="9" y2="20" />
                {sidebarCollapsed ? <polyline points="13 9 16 12 13 15" /> : <polyline points="15 9 12 12 15 15" />}
              </svg>
              <span>{t(sidebarCollapsed ? '展开菜单' : '收起菜单')}</span>
            </button>
          )}
        </nav>
        <div className="sidebar-footer">
          <button className={`sidebar-item ${page === 'settings' ? 'active' : ''}`}
            title={t("设置")} aria-label={t("设置")}
            aria-current={page === 'settings' ? 'page' : undefined} onClick={() => navigate('settings')}>
            <Settings size={19} /><span>{t("设置")}</span>
          </button>
          {layout !== 'portrait' && !sidebarCollapsed && <AccountSidebar onCheckpoint={captureAccountCheckpoint} />}
          <div className="footer-note"><span className="footer-brand">{t(appInfo?.appName || '红果短剧')}</span><span>{versionLabel ? `v${versionLabel}` : ''}</span></div>
        </div>
      </aside>
      <div className="main-wrapper">
        <header className="window-toolbar">
          <div className="toolbar-title-group">
            <span className="toolbar-location">{t(currentPage?.label)}</span>
            {page === 'player' && !actionsHidden && deviceProfile && (() => {
              const deviceLabel = [deviceProfile.brand, deviceProfile.model].filter(Boolean).join(' ');
              if (!deviceLabel) return null;
              return (
                <button
                  type="button"
                  className={`toolbar-device-pill${deviceRotating ? ' is-rotating' : ''}`}
                  disabled={deviceRotating}
                  title={t('当前设备：{0}（点击切换）', [deviceLabel])}
                  aria-label={t('当前设备：{0}（点击切换）', [deviceLabel])}
                  onClick={async () => {
                    if (deviceRotating || !window.electronAPI?.rotateDeviceFingerprint) return;
                    setDeviceRotating(true);
                    try {
                      const res = await window.electronAPI.rotateDeviceFingerprint();
                      if (res?.success && res.profile) setDeviceProfile(res.profile);
                    } finally {
                      setDeviceRotating(false);
                    }
                  }}
                >
                  <span className="toolbar-device-dot" aria-hidden="true" />
                  <svg className="toolbar-device-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
                    <path d="M11 18.2h2" />
                  </svg>
                  <span className="toolbar-device-name">{deviceLabel}</span>
                </button>
              );
            })()}
          </div>
          {page === 'player' && layout === 'portrait' && <PageMenu items={visibleMenu} page={page} onNavigate={navigate} />}
          <div className="toolbar-actions">
            <span className="toolbar-caption">{t(appInfo?.preview ? '功能预览' : '红果短剧')}</span>
            {page === 'player' && <span id="player-toolbar-cast" className="toolbar-cast-slot" hidden={actionsHidden} />}
            {(page === 'player' || page === 'immersive') && <button className="btn btn-outline btn-sm" onClick={() => { setEpisodesOpen(false); toggleStealth(true); }} title={t("小窗置顶播放并在支持的系统上跨虚拟桌面可见；鼠标移开时暂停隐藏，移回继续；Esc 退出")}>{t("小窗模式")}</button>}
            {page === 'player' && <button className="btn btn-outline btn-sm player-actions-toggle" aria-pressed={actionsHidden || borderless && layout === 'portrait'}
              onClick={() => {
                if (borderless && layout === 'portrait') { setBorderless(false); setActionsHidden(false); }
                else setActionsHidden(hidden => !hidden);
              }}>{t(actionsHidden || borderless && layout === 'portrait' ? '显示按钮' : '隐藏按钮')}</button>}
            {page === 'player' && layout === 'portrait' && <button className="btn btn-outline btn-sm borderless-toggle" aria-pressed={borderless}
              onClick={() => setBorderless(value => !value)}>{t(borderless ? '恢复边框' : '去掉边框')}</button>}
            {page === 'player' && lightsOffEnabled && <button type="button" className={`btn btn-outline btn-sm lights-toggle ${lightsDimmed ? 'lights-toggle-on' : ''} ${lightsDimmed && lightsButtonSettled ? 'lights-toggle-settled' : ''}`}
              aria-pressed={lightsDimmed} aria-label={t(lightsDimmed ? '开灯' : '关灯')}
              title={t(lightsDimmed ? '开灯（恢复周围亮度，也可按 Esc）' : '关灯：压暗周边界面，聚焦画面')}
              onClick={() => toggleLightsDimmed(!lightsDimmed)}>
              {lightsDimmed ? <Sun size={15} /> : <Moon size={15} />}{t(lightsDimmed ? '开灯' : '关灯')}
            </button>}
            <button className="btn btn-outline btn-sm pin-toggle" aria-pressed={alwaysOnTop} disabled={pinBusy}
              aria-label={t(alwaysOnTop ? '取消置顶' : '置顶')} title={t(alwaysOnTop ? '取消置顶' : '置顶')}
              onClick={async () => {
                setPinBusy(true);
                try { setAlwaysOnTop(await window.electronAPI.setAlwaysOnTop(!alwaysOnTop)); }
                catch { setStorageError('置顶切换失败，请重试。'); }
                finally { setPinBusy(false); }
              }}><svg width="17" height="17" viewBox="0 0 24 24" fill={alwaysOnTop ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3h8l-1 6 4 4v2H5v-2l4-4-1-6Z" /><path d="M12 15v6" /></svg></button>
            <button className="btn btn-outline btn-sm layout-toggle" onClick={toggleLayout}
              disabled={layoutBusy} aria-pressed={layout === 'portrait'}
              aria-label={t(layout === 'portrait' ? '切换横屏版' : '切换竖屏版')}
              title={t(layout === 'portrait' ? '恢复横屏窗口与布局' : '切换竖屏窗口，放大竖屏视频')}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
                {layout === 'portrait' ? <rect x="3" y="6" width="18" height="12" rx="2" /> : <rect x="6" y="3" width="12" height="18" rx="2" />}
              </svg>
              {t(layoutBusy ? '切换中…' : layout === 'portrait' ? '横屏版' : '竖屏版')}
            </button>
          </div>
        </header>
        <nav className="compact-navigation" aria-label={t("竖屏导航")}>
          {visibleMenu.map((item) => {
            const Icon = item.icon;
            const badgeText = item.id === 'manager' ? downloadBadgeText : '';
            return <button key={item.id} aria-current={page === item.id ? 'page' : undefined}
              onClick={() => navigate(item.id)} title={badgeText ? t('{0}（{1} 项进行中）', [t(item.label), badgeText]) : t(item.label)}>
              <span className="compact-nav-icon">
                <Icon size={18} />
                {badgeText && <i className="sidebar-icon-badge" aria-hidden="true">{badgeText}</i>}
              </span>
              <span>{t(item.label)}</span>
            </button>;
          })}
        </nav>
        {!appInfo?.preview && <AppUpdateNotice />}
        {stealthMode && <div className="stealth-toolbar"><span>{t("移开暂停隐藏 · 移回继续")}</span><div className="stealth-toolbar-actions">
          <button className="btn btn-outline btn-sm" disabled={wakeSettingsOpening} onClick={async () => {
            if (wakeSettingsOpening) return;
            setWakeSettingsOpening(true);
            try {
              const result = await window.electronAPI.setStealthMode(false);
              if (!result?.success) throw new Error(result?.error || '小窗切换失败，请重试');
              setWakeRegionFocus(value => value + 1);
              navigate('settings');
            } catch (error) { setStorageError(error.message || '小窗切换失败，请重试'); }
            finally { setWakeSettingsOpening(false); }
          }}>{t('设置唤醒区域')}</button>
          <button className="btn btn-outline btn-sm" disabled={wakeSettingsOpening} onClick={() => toggleStealth(false)}>{t("退出小窗")}</button>
        </div></div>}
        {stealthError && <div className="app-storage-error" role="alert">{t(stealthError)}</div>}
        {postDownloadCountdown !== null && (
          <div className="app-post-download-banner" role="alertdialog" aria-live="assertive" aria-label={t('下载完成自动关闭倒计时')}>
            <span className="app-post-download-copy">
              <Bell size={16} />
              <span>{t('本批次下载已全部完成，程序将在 {0} 秒后自动关闭', [postDownloadCountdown])}</span>
            </span>
            <div className="app-post-download-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={cancelPostDownloadCountdown}>{t('立即取消')}</button>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => void executePostDownloadQuit()}>{t('立即关闭')}</button>
            </div>
          </div>
        )}
        {postDownloadNotice && postDownloadCountdown === null && (
          <div className="app-post-download-notice" role="status">
            <span>{t(postDownloadNotice)}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setPostDownloadNotice('')}>{t('关闭提示')}</button>
          </div>
        )}
        {storageError && <div className="app-storage-error" role="alert"><span>{t(storageError)}</span><div className="app-storage-error-actions">{storageErrorRetryable && <button className="btn btn-primary btn-sm" disabled={storageRetrying} onClick={handleRetrySaveStore}>{t(storageRetrying ? "正在重试..." : "重试保存")}</button>}<button className="btn btn-outline btn-sm" onClick={() => { setStorageError(''); setStorageErrorRetryable(false); }}>{t("关闭提示")}</button></div></div>}
        {visited.map((id) => <main className="main-content" data-page={id} hidden={page !== id}
          aria-label={page === id ? t(currentPage?.label) : undefined} key={id}>{renderPage(id)}</main>)}
      </div>
    </div>
  );
}
