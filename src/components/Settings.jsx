import { DOWNLOAD_QUALITY_OPTIONS, normalizeSavedDownloadQuality, downloadQualityLabel } from './qualityModel.mjs';
import { t, useLanguage } from '../i18n';
import React, { useState, useEffect, useRef } from 'react';
import { useDanmakuSource, writeDanmakuSource } from './danmakuSource.mjs';
import useDialogKeyboard from './useDialogKeyboard';
import './Settings.css';
import AppearanceSettings from './AppearanceSettings';
import SidebarModulesSettings from './SidebarModulesSettings';
import ShortcutSettings from './ShortcutSettings';
import StealthWakeRegion from './StealthWakeRegion.jsx';
import CustomSources from './CustomSources';
import SourcePackSettings from './SourcePackSettings';
import BuiltinSources from './BuiltinSources';
import { RollingNumber, SoftKnob, SoftStatusBars, useSkin, useSoftCheckboxDrag } from './SoftControls';
import { Settings, Folder, Check, Globe, X, RefreshCw, AlertCircle, Trash2 } from './icons';

const CACHE_CATEGORY_META = [
  { id: 'browser', label: '浏览器与界面缓存', desc: '封面图片、页面脚本与界面渲染缓存' },
  { id: 'compat', label: '播放兼容转码缓存', desc: '兼容播放时生成的临时转码视频文件' },
  { id: 'online', label: '在线播放临时缓存', desc: '在线观看时预加载的视频分段缓存' },
];

function formatCacheBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(value >= 10 ? 1 : 2)} ${units[i]}`;
}

function normalizeCacheStatus(res) {
  const incoming = Array.isArray(res?.categories) ? res.categories : [];
  const categories = CACHE_CATEGORY_META.map(meta => {
    const found = incoming.find(item => item && item.id === meta.id);
    return {
      id: meta.id,
      bytes: Math.max(0, Number(found?.bytes) || 0),
      files: Math.max(0, Number(found?.files) || 0),
    };
  });
  const computedTotal = categories.reduce((sum, item) => sum + item.bytes, 0);
  const totalBytes = Number.isFinite(Number(res?.totalBytes)) ? Math.max(0, Number(res.totalBytes)) : computedTotal;
  const computedFiles = categories.reduce((sum, item) => sum + item.files, 0);
  const totalFiles = Number.isFinite(Number(res?.totalFiles)) ? Math.max(0, Number(res.totalFiles)) : computedFiles;
  return { totalBytes, totalFiles, categories };
}


const FORMAT_PRESETS = [
  { label: '剧名_第N集', value: '剧名 集数' },
  { label: '剧名_第N集_标题', value: '剧名 集数 标题' },
];

const PROXY_MODES = [
  { value: 'system', label: '跟随系统', desc: '接口与下载读取启动环境代理；发现页等浏览器请求使用系统代理' },
  { value: 'custom', label: '手动指定', desc: '填写 HTTP/HTTPS 代理地址与端口，忽略环境变量中的绕过规则（NO_PROXY）' },
  { value: 'direct', label: '强制直连', desc: '忽略一切代理，直接连接' },
];

// 常见代理软件默认端口，方便一键填入
const PORT_PRESETS = [
  { label: 'Clash / Mihomo', port: 7890 },
  { label: 'V2rayN', port: 10809 },
  { label: 'Shadowsocks', port: 1080 },
  { label: 'Burp / 抓包', port: 8080 },
];

const DOWNLOAD_ENCODER_CHOICES = [
  { value: 'auto', label: '自动（优先可用显卡，不可用时回退 CPU）' },
  { value: 'nvenc', label: 'NVIDIA 显卡（NVENC）', platforms: ['win32', 'linux'] },
  { value: 'amf', label: 'AMD 显卡（AMF）', platforms: ['win32'] },
  { value: 'qsv', label: 'Intel 显卡（QSV）', platforms: ['win32', 'linux'] },
  { value: 'mf', label: 'Windows 通用显卡（MediaFoundation）', platforms: ['win32'] },
  { value: 'videotoolbox', label: 'Apple 芯片 / 显卡（VideoToolbox）', platforms: ['darwin'] },
  { value: 'vaapi', label: 'Linux 显卡（VAAPI）', platforms: ['linux'] },
];
const VALID_DOWNLOAD_ENCODERS = ['auto', 'nvenc', 'amf', 'qsv', 'mf', 'videotoolbox', 'vaapi', 'cpu'];

/** 已保存设置 -> 当前生效的代理描述 */
function describeProxy(settings) {
  if (!settings || settings.proxy_enabled !== true) {
    return { on: false, text: '未启用（所有请求直连）' };
  }
  const mode = settings.proxy_mode || 'system';
  if (mode === 'direct') {
    return { on: false, text: '已开启但模式为「强制直连」' };
  }
  if (mode === 'custom') {
    const host = (settings.proxy_host || '').trim();
    const port = (settings.proxy_port || '').toString().trim();
    if (!host) return { on: false, text: '已开启，但未填写代理地址' };
    return { on: true, text: `${host}${port ? ':' + port : ''}` };
  }
  return { on: true, text: '接口/下载跟随启动环境，浏览器跟随系统' };
}

const SETTINGS_SECTIONS = [
  ['appearance', '外观'], ['playback', '播放设置'], ['downloads', '下载设置'],
  ['network', '来源与网络'], ['updates', '通知与更新'],
];

function SettingsPage({
  active = true,
  preview = false,
  configNote = '',
  wakeRegionFocus = 0,
  sectionFocus = null,
  incomingStrategyDraft = null,
  onConsumeIncomingDraft = null,
  onNavigate = null,
}) {
  useLanguage();
  const skin = useSkin();
  const danmakuSource = useDanmakuSource();
  const [settings, setSettings] = useState(null);
  const [section, setSection] = useState('appearance');
  const settingsPage = useRef(null);
  useSoftCheckboxDrag(settingsPage);
  useEffect(() => { if (wakeRegionFocus) setSection('playback'); }, [wakeRegionFocus]);
  useEffect(() => {
    if (!sectionFocus?.section) return;
    setSection(sectionFocus.section);
    settingsPage.current?.closest('.main-content')?.scrollTo({ top: 0 });
  }, [sectionFocus?.ts]);
  const [saved, setSaved] = useState(false);
  const [confirmAutoDelete, setConfirmAutoDelete] = useState(false);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxyDraft, setProxyDraft] = useState(null);
  const [testResult, setTestResult] = useState(null);
  const [testing, setTesting] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pictureModeSaving, setPictureModeSaving] = useState(false);
  const [pictureModeNotice, setPictureModeNotice] = useState('');
  const [pictureModeError, setPictureModeError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [passthroughKey, setPassthroughKey] = useState('');
  const [passthroughRecording, setPassthroughRecording] = useState(false);
  const [passthroughSaving, setPassthroughSaving] = useState(false);
  const [passthroughMsg, setPassthroughMsg] = useState('');
  const [passthroughErr, setPassthroughErr] = useState('');
  const [tastePrefer, setTastePrefer] = useState('');
  const [tasteBlock, setTasteBlock] = useState('');
  const [tasteSaving, setTasteSaving] = useState(false);
  const [tasteMsg, setTasteMsg] = useState('');
  const [rotatingDevice, setRotatingDevice] = useState(false);
  const [cacheStatus, setCacheStatus] = useState(() => normalizeCacheStatus(null));
  const [cacheLoading, setCacheLoading] = useState(false);
  const [cacheClearing, setCacheClearing] = useState('');
  const [cacheNotice, setCacheNotice] = useState('');
  const [cacheError, setCacheError] = useState('');
  const cacheRequestVersion = useRef(0);

  const loadCacheStatus = async () => {
    if (typeof window.electronAPI?.appCacheStatus !== 'function') return;
    const version = ++cacheRequestVersion.current;
    setCacheLoading(true);
    setCacheError('');
    try {
      const res = await window.electronAPI.appCacheStatus();
      if (version !== cacheRequestVersion.current) return;
      if (res && res.success === false) {
        setCacheError(res.error || '缓存统计失败，请重试');
        return;
      }
      setCacheStatus(normalizeCacheStatus(res));
    } catch (error) {
      if (version === cacheRequestVersion.current) {
        setCacheError(error?.message || '缓存统计失败，请重试');
      }
    } finally {
      if (version === cacheRequestVersion.current) setCacheLoading(false);
    }
  };

  const handleClearCache = async (target = 'all') => {
    if (cacheClearing || typeof window.electronAPI?.clearAppCache !== 'function') return;
    const version = ++cacheRequestVersion.current;
    setCacheClearing(target);
    setCacheNotice('');
    setCacheError('');
    try {
      const res = await window.electronAPI.clearAppCache(target);
      if (version !== cacheRequestVersion.current) return;
      if (res?.status) setCacheStatus(normalizeCacheStatus(res.status));
      if (res && res.success === false) {
        setCacheError(res.error || '缓存清理失败，请重试');
        return;
      }
      const freed = Math.max(0, Number(res?.freed) || 0);
      const remaining = Math.max(0, Number(res?.remainingBytes) || 0);
      if (freed > 0 && remaining > 0) {
        setCacheNotice(t('已清理缓存，释放 {0}；其余运行中缓存将在重启后释放', [formatCacheBytes(freed)]));
      } else if (freed > 0) {
        setCacheNotice(t('已清理缓存，释放 {0}', [formatCacheBytes(freed)]));
      } else if (remaining > 0) {
        setCacheNotice(t('当前缓存正在使用中，重启应用后将完全释放'));
      } else {
        setCacheNotice(t('暂无可清理的缓存'));
      }
      if (!res?.status) void loadCacheStatus();
    } catch (error) {
      if (version === cacheRequestVersion.current) {
        setCacheError(error?.message || '缓存清理失败，请重试');
      }
    } finally {
      if (version === cacheRequestVersion.current) setCacheClearing('');
    }
  };
  const [deviceNotice, setDeviceNotice] = useState('');
  const [deviceProfile, setDeviceProfile] = useState(null);
  const [autoRotateDevice, setAutoRotateDevice] = useState(true);
  const [savingAutoRotate, setSavingAutoRotate] = useState(false);
  const [lastGpuEncoder, setLastGpuEncoder] = useState('auto');
  const [hwDetecting, setHwDetecting] = useState(false);
  const [hwDetectResult, setHwDetectResult] = useState(null);
  const [hwDetectError, setHwDetectError] = useState('');
  const passthroughCapturedKey = useRef(null);
  const testVersion = useRef(0);
  const savingRef = useRef(false);
  const pictureModeRequest = useRef({ pending: false, version: 0 });
  const editedKeys = useRef(new Set());
  const pendingPatch = useRef({});
  const queuedSave = useRef(false);
  const debounceTimer = useRef(null);
  const savedTimer = useRef(null);

  const withSettingsDefaults = value => ({
    download_quality: 'auto',
    download_codec: 'h264',
    download_encoder: 'auto',
    download_allow_lower_quality: true,
    fast_conversion: false,
    max_concurrent_transcode: 1,
    app_update_concurrency: 4,
    picture_in_picture_mode: 'custom',
    lights_off_mode: false,
    background_compat_transcode: false,
    auto_next_season: false,
    minimize_to_tray: false,
    tray_pause_on_hide: true,
    ...value,
  });

  const loadSettings = async () => {
    setLoadError('');
    try {
      const loaded = withSettingsDefaults(await window.electronAPI.getSettings());
      setSettings(loaded);
      if (loaded.download_encoder && loaded.download_encoder !== 'cpu') setLastGpuEncoder(loaded.download_encoder);
      setTastePrefer((loaded.taste_prefer_tags || []).join('，'));
      setTasteBlock((loaded.taste_block_tags || []).join('，'));
    } catch (error) { setLoadError(error.message || '设置加载失败，请重试'); }
  };

  // 重新进入设置页时同步播放器里刚改过的共享选项；保留用户未保存的字段。
  const refreshSettings = async () => {
    if (savingRef.current) return;
    const modeVersion = pictureModeRequest.current.version;
    try {
      const fresh = withSettingsDefaults(await window.electronAPI.getSettings());
      setSettings(prev => {
        if (!prev) return fresh;
        const merged = { ...fresh };
        for (const key of editedKeys.current) {
          if (Object.hasOwn(prev, key)) merged[key] = prev[key];
        }
        if (pictureModeRequest.current.pending || modeVersion !== pictureModeRequest.current.version) {
          merged.picture_in_picture_mode = prev.picture_in_picture_mode;
        }
        return merged;
      });
      setLoadError('');
    } catch (error) {
      setLoadError(error.message || '设置加载失败，请重试');
    }
  };

  useEffect(() => () => { testVersion.current++; clearTimeout(savedTimer.current); clearTimeout(debounceTimer.current); }, []);

  useEffect(() => {
    if (!active) {
      testVersion.current++;
      setConfirmAutoDelete(false);
      setTesting(false);
      setTestResult(null);
      setPassthroughRecording(false);
      return;
    }
    void refreshSettings();
    void loadCacheStatus();
    let cancelled = false;
    window.electronAPI?.getMousePassthrough?.().then(state => {
      if (!cancelled && state && typeof state === 'object') setPassthroughKey(state.accelerator || '');
    }).catch(() => {});
    window.electronAPI?.getDeviceFingerprint?.().then(state => {
      if (!cancelled && state?.success) {
        if (state.profile) setDeviceProfile(state.profile);
        setAutoRotateDevice(state.autoRotate !== false);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [active]);

  const formatHotkeyLabel = (value) => value
    ? value.replaceAll('CommandOrControl', navigator.platform?.includes('Mac') ? 'Cmd' : 'Ctrl').replaceAll('Command', 'Cmd').replaceAll('Control', 'Ctrl')
    : '';

  const savePassthroughKey = async (nextKey) => {
    if (!window.electronAPI?.setMousePassthroughKey || passthroughSaving) return;
    setPassthroughSaving(true);
    setPassthroughErr('');
    setPassthroughMsg('');
    try {
      const res = await window.electronAPI.setMousePassthroughKey(nextKey);
      if (!res?.success) throw new Error(res?.error || '快捷键保存失败');
      setPassthroughKey(res.accelerator || '');
      setPassthroughMsg(res.accelerator ? '已保存，可在任意窗口切换鼠标穿透' : '已停用鼠标穿透快捷键');
    } catch (error) {
      setPassthroughErr(error?.message || '快捷键保存失败');
    } finally {
      setPassthroughSaving(false);
    }
  };

  const recordPassthroughKey = (event) => {
    if (!passthroughRecording || event.repeat || event.isComposing) return;
    if (event.key === 'Tab') { setPassthroughRecording(false); return; }
    event.preventDefault(); event.stopPropagation();
    if (event.key === 'Escape') { setPassthroughRecording(false); setPassthroughErr(''); return; }
    if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) return;
    const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : /^Digit[0-9]$/.test(event.code) ? event.code.slice(5) : event.code === 'Space' ? 'Space' : event.key.toUpperCase();
    if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space)$/.test(key) || (!/^F\d+$/.test(key) && !event.ctrlKey && !event.metaKey && !event.altKey)) {
      setPassthroughErr('请按 Ctrl、Cmd 或 Alt 加字母、数字或空格，或 F1–F12');
      return;
    }
    passthroughCapturedKey.current = event.code || event.key;
    const combo = [event.ctrlKey && 'Control', event.metaKey && 'Command', event.altKey && 'Alt', event.shiftKey && 'Shift', key].filter(Boolean).join('+');
    setPassthroughKey(combo);
    setPassthroughRecording(false);
    setPassthroughErr('');
    setPassthroughMsg('新组合键已录入，请点击保存');
  };

  const saveTaste = async ({ clearDisliked = false } = {}) => {
    if (!window.electronAPI?.saveTastePreferences || tasteSaving) return;
    setTasteSaving(true);
    setTasteMsg('');
    try {
      const payload = clearDisliked
        ? { clearDisliked: true }
        : { preferTags: tastePrefer, blockTags: tasteBlock };
      const res = await window.electronAPI.saveTastePreferences(payload);
      if (!res?.success) throw new Error(res?.error || '偏好保存失败');
      const nextSettings = {
        ...settings,
        taste_prefer_tags: res.taste_prefer_tags || [],
        taste_block_tags: res.taste_block_tags || [],
        disliked_series_ids: res.disliked_series_ids || [],
      };
      setSettings(nextSettings);
      if (!clearDisliked) {
        setTastePrefer(nextSettings.taste_prefer_tags.join('，'));
        setTasteBlock(nextSettings.taste_block_tags.join('，'));
      }
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: nextSettings }));
      setTasteMsg(clearDisliked ? '已清空不感兴趣记录' : '已保存刷剧偏好，立即生效');
    } catch (error) {
      setTasteMsg(error?.message || '偏好保存失败');
    } finally {
      setTasteSaving(false);
    }
  };

  const handleToggleAutoRotate = async (checked) => {
    if (!window.electronAPI?.setAutoRotateDeviceFingerprint || savingAutoRotate) return;
    const previous = autoRotateDevice;
    setAutoRotateDevice(checked);
    setSavingAutoRotate(true);
    setDeviceNotice('');
    try {
      const res = await window.electronAPI.setAutoRotateDeviceFingerprint(checked);
      if (!res?.success) throw new Error(res?.error || '设置保存失败，请重试');
      setAutoRotateDevice(res.autoRotate !== false);
    } catch (error) {
      setAutoRotateDevice(previous);
      setDeviceNotice(error?.message || '设置保存失败，请重试');
    } finally {
      setSavingAutoRotate(false);
    }
  };

  const handleRotateDevice = async () => {
    if (!window.electronAPI?.rotateDeviceFingerprint || rotatingDevice) return;
    setRotatingDevice(true);
    setDeviceNotice('');
    try {
      const res = await window.electronAPI.rotateDeviceFingerprint();
      if (!res?.success) throw new Error(res?.error || '切换失败，请重试');
      if (res.profile) setDeviceProfile(res.profile);
      const label = [res.profile?.brand, res.profile?.model].filter(Boolean).join(' ');
      setDeviceNotice(label ? t('已切换为新的匿名设备信息：{0}', [label]) : t('已切换为新的匿名设备信息'));
    } catch (error) {
      setDeviceNotice(error?.message || '切换失败，请重试');
    } finally {
      setRotatingDevice(false);
    }
  };

  const detectEncoders = async (force = true) => {
    if (hwDetecting || typeof window.electronAPI?.detectHardwareEncoders !== 'function') return;
    setHwDetecting(true);
    setHwDetectError('');
    try {
      const res = await window.electronAPI.detectHardwareEncoders({ force });
      if (res?.success) setHwDetectResult(res);
      else setHwDetectError(res?.error || '硬件编码器检测失败');
    } catch (error) {
      setHwDetectError(error?.message || '硬件编码器检测失败');
    } finally {
      setHwDetecting(false);
    }
  };

  const EDITABLE_KEYS = ['root', 'name_format', 'download_quality', 'download_codec', 'download_encoder', 'download_allow_lower_quality', 'download_metadata', 'fast_conversion', 'cache_next_episode', 'auto_next_season', 'minimize_to_tray', 'tray_pause_on_hide', 'compat_mode', 'background_compat_transcode', 'lights_off_mode', 'auto_delete_watched', 'show_danmaku_controls', 'max_concurrent', 'max_concurrent_transcode', 'proxy_enabled', 'proxy_mode', 'proxy_host', 'proxy_port', 'proxy_username', 'proxy_password', 'watch_updates_enabled', 'watch_notifications_enabled', 'app_updates_enabled', 'app_update_concurrency'];

  const flushPendingSave = async () => {
    clearTimeout(debounceTimer.current);
    debounceTimer.current = null;
    if (Object.keys(pendingPatch.current).length === 0) return;
    if (savingRef.current) { queuedSave.current = true; return; }
    await persist(pendingPatch.current, false);
  };

  const update = (key, value, { defer = false } = {}) => {
    editedKeys.current.add(key);
    pendingPatch.current[key] = value;
    setSettings((prev) => ({ ...prev, [key]: value }));
    setSaved(false);
    setSaveError('');
    clearTimeout(debounceTimer.current);
    if (defer) {
      debounceTimer.current = setTimeout(() => { void flushPendingSave(); }, 350);
    } else {
      debounceTimer.current = null;
      return flushPendingSave();
    }
  };

  const changePictureInPictureMode = async (event) => {
    const mode = event.target.value;
    const request = pictureModeRequest.current;
    if (!['native', 'custom'].includes(mode) || request.pending) return;
    request.pending = true;
    request.version++;
    const previous = settings.picture_in_picture_mode === 'native' ? 'native' : 'custom';
    setSettings(prev => ({ ...prev, picture_in_picture_mode: mode }));
    setPictureModeSaving(true);
    setPictureModeNotice('');
    setPictureModeError('');
    try {
      const result = await window.electronAPI.saveSettings({ picture_in_picture_mode: mode });
      if (!result?.success) throw new Error(result?.error || '画中画小窗设置保存失败，请重试');
      setPictureModeNotice('已自动保存，下次开启悬浮窗时生效');
    } catch (error) {
      setSettings(prev => ({ ...prev, picture_in_picture_mode: previous }));
      setPictureModeError(error.message || '画中画小窗设置保存失败，请重试');
    } finally {
      request.pending = false;
      request.version++;
      setPictureModeSaving(false);
    }
  };

  const selectFolder = async () => {
    try {
      const dir = await window.electronAPI.selectFolder();
      if (dir) update('root', dir);
    } catch (error) { setSaveError(error.message || '文件夹选择失败，请重试'); }
  };

  const persist = async (next, isProxy = false) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaved(false);
    setSaveError('');
    const submitted = {};
    let shouldFlushQueue = false;
    try {
      // 只提交本次改动的字段，保留其他区域较新的配置
      for (const key of EDITABLE_KEYS) {
        if (isProxy) {
          if (key.startsWith('proxy_') && Object.hasOwn(next, key)) submitted[key] = next[key];
        } else if (Object.hasOwn(next, key) && editedKeys.current.has(key)) {
          submitted[key] = next[key];
        }
      }
      if (isProxy) submitted.clear_proxy_password = next.clear_proxy_password === true && !String(next.proxy_password || '');
      if (Object.keys(submitted).length === 0) return;
      const res = await window.electronAPI.saveSettings(submitted);
      if (!res?.success) throw new Error(res?.error || '设置未保存，请重试');
      if (isProxy) closeProxy();
      else {
        for (const [key, val] of Object.entries(submitted)) {
          if (pendingPatch.current[key] === val) {
            delete pendingPatch.current[key];
            editedKeys.current.delete(key);
          }
        }
      }
      const fresh = withSettingsDefaults(await window.electronAPI.getSettings());
      const merged = { ...fresh, ...(isProxy ? {} : submitted) };
      for (const key of editedKeys.current) {
        if (Object.hasOwn(pendingPatch.current, key)) merged[key] = pendingPatch.current[key];
      }
      setSettings(merged);
      window.dispatchEvent(new CustomEvent('hongguo-playback-settings', { detail: merged }));
      setSaved(true);
      clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 2000);
      shouldFlushQueue = queuedSave.current && Object.keys(pendingPatch.current).length > 0;
    } catch (error) {
      setSaveError(error.message || '设置保存失败，请重试');
    } finally {
      queuedSave.current = false;
      savingRef.current = false;
      setSaving(false);
    }
    if (shouldFlushQueue) await flushPendingSave();
  };

  const closeProxy = () => {
    testVersion.current++;
    setTesting(false);
    setProxyOpen(false);
    setProxyDraft(null);
    setTestResult(null);
  };

  // ===== 代理弹窗 =====
  const openProxyModal = () => {
    testVersion.current++;
    setProxyDraft({
      proxy_enabled: settings.proxy_enabled === true,
      proxy_mode: settings.proxy_mode || 'system',
      proxy_host: settings.proxy_host || '127.0.0.1',
      proxy_port: settings.proxy_port || 7890,
      proxy_username: settings.proxy_username || '',
      proxy_password: '',
      clear_proxy_password: false,
    });
    setTestResult(null);
    setSaveError('');
    setProxyOpen(true);
  };

  const patchDraft = (key, value) => {
    testVersion.current++;
    setProxyDraft((prev) => ({ ...prev, [key]: value }));
    setTesting(false);
    setTestResult(null);
  };

  const runTest = async () => {
    const request = ++testVersion.current;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.electronAPI.testProxy(proxyDraft);
      if (request === testVersion.current) setTestResult(res);
    } catch (e) {
      if (request === testVersion.current) setTestResult({ success: false, error: e.message });
    } finally {
      if (request === testVersion.current) setTesting(false);
    }
  };

  const applyProxy = () => persist({ ...settings, ...proxyDraft }, true);

  useDialogKeyboard(active && proxyOpen, () => { if (!savingRef.current) closeProxy(); }, '.proxy-modal');
  useDialogKeyboard(active && confirmAutoDelete, () => setConfirmAutoDelete(false), '.settings-auto-delete-confirm');

  if (!settings) {
    return <div className="settings-container">{t(loadError ? <div role="alert"><p>{t(loadError)}</p><button className="btn btn-outline" onClick={loadSettings}>{t("重新加载")}</button></div> : '加载中...')}</div>;
  }

  const proxyInfo = describeProxy(settings);
  const mode = proxyDraft ? proxyDraft.proxy_mode : 'system';

  return (
    <div className="settings-container" ref={settingsPage}>
      <div className="settings-header duplicate-page-title">
        <Settings size={22} />
        <div><h2>{t("设置")}</h2></div>
      </div>

      <div className="settings-layout">
      <nav className="settings-sections" aria-label={t("设置分类")}>
        {SETTINGS_SECTIONS.map(([id, name]) => <button type="button" key={id} aria-current={section === id ? 'page' : undefined}
          onClick={() => {
            setSection(id);
            settingsPage.current?.closest('.main-content')?.scrollTo({ top: 0 });
          }}>{t(name)}</button>)}
      </nav>
      <div className="settings-section-content" aria-label={t(SETTINGS_SECTIONS.find(([id]) => id === section)?.[1])}>
      {section === 'downloads' && configNote && <p className="alert alert-error" role="alert">{t(configNote)}</p>}
      <section className="settings-card settings-appearance" aria-label={t("外观设置")} hidden={section !== 'appearance'}><AppearanceSettings active={active && section === 'appearance'} /></section>
      <section className="settings-card" aria-label={t("侧边栏模块设置")} hidden={section !== 'appearance'}><SidebarModulesSettings /></section>
      <fieldset className="settings-card" disabled={saving} hidden={section !== 'network'} aria-label={t("网络代理")}>
        <div className="settings-group">
          <label className="settings-label">{t("网络代理")}</label>
          <div className="proxy-status-row">
            <span className={`proxy-dot ${proxyInfo.on ? 'proxy-dot-on' : 'proxy-dot-off'}`} />
            <span className="proxy-status-text">
              {t(proxyInfo.on ? <>{t("已启用：")}<code>{proxyInfo.text}</code></> : proxyInfo.text)}
            </span>
            <button className="btn btn-outline btn-sm" onClick={openProxyModal}>
              <Globe size={15} />{t("配置代理")}</button>
          </div>
          {section === 'network' && settings.proxy_password_warning && <p className="alert alert-error" role="alert">{t(settings.proxy_password_warning)}</p>}
          <details className="settings-disclosure">
            <summary>{t("代理说明")}</summary>
            <p className="settings-hint">{t("手动代理用于接口、下载和应用内浏览器；跟随系统时，接口与下载读取启动时的环境代理及绕过规则，发现页等浏览器请求使用系统代理。保存后立即生效。")}</p>
          </details>
        </div>

      </fieldset>
      <div hidden={section !== 'playback'}><ShortcutSettings active={active && section === 'playback'} /></div>
      <section className="settings-card" aria-label={t("画中画小窗设置")} hidden={section !== 'playback'}>
        <div className="settings-group">
          <label className="settings-label" htmlFor="picture-in-picture-mode">{t("画中画小窗")}</label>
          <select id="picture-in-picture-mode" className="input-field select-field"
            value={settings.picture_in_picture_mode === 'native' ? 'native' : 'custom'}
            disabled={!active || saving || pictureModeSaving}
            aria-describedby="picture-in-picture-mode-hint"
            onChange={changePictureInPictureMode}>
            <option value="native">{t("系统原生")}</option>
            <option value="custom">{t("应用自带")}</option>
          </select>
          <p className="settings-hint" id="picture-in-picture-mode-hint">{t("自动保存。已打开的小窗不会被中断或切换，下次开启时生效。")}</p>
          {(pictureModeSaving || pictureModeNotice) && <p className="settings-hint" role="status">{t(pictureModeSaving ? '正在保存…' : pictureModeNotice)}</p>}
          {pictureModeError && <p className="appearance-error" role="alert">{t(pictureModeError)}</p>}
        </div>
      </section>
      <section className="settings-card" aria-label={t('小窗模式')} hidden={section !== 'playback'}>
        <StealthWakeRegion active={active && section === 'playback'} focusRequest={wakeRegionFocus} />
      </section>
      <div className="settings-source-cards" hidden={section !== 'network'}>
        <BuiltinSources />
        <SourcePackSettings
          incomingDraft={incomingStrategyDraft}
          onConsumeIncomingDraft={onConsumeIncomingDraft}
          onOpenDiagnostics={onNavigate ? () => onNavigate('diagnostics') : undefined}
        />
        <CustomSources active={active && section === 'network'} />
        {window.electronAPI?.rotateDeviceFingerprint && (
          <section className="settings-card" aria-label={t('设备指纹轮换')}>
            <div className="settings-group device-fingerprint-group">
              <div className="device-fingerprint-head">
                <span className="settings-label">{t('设备指纹轮换')}</span>
                {deviceProfile && (
                  <span className="settings-hint device-fingerprint-current">
                    {t('当前设备：{0}', [[deviceProfile.brand, deviceProfile.model].filter(Boolean).join(' ')])}
                  </span>
                )}
              </div>
              <label className="proxy-switch-row">
                <input
                  type="checkbox"
                  aria-label={t('播放异常时自动切换设备指纹')}
                  checked={autoRotateDevice}
                  disabled={savingAutoRotate}
                  onChange={event => handleToggleAutoRotate(event.target.checked)}
                />
                <span className="proxy-switch-text">
                  {t('播放异常时自动切换')}
                  <em>{t('遇到加载失败或频繁限制时，自动切换为另一组匿名设备信息并重试；也可随时手动切换。')}</em>
                </span>
              </label>
              <div>
                <button type="button" className="btn btn-outline btn-sm" disabled={rotatingDevice} onClick={handleRotateDevice}>
                  <RefreshCw size={14} className={rotatingDevice ? 'spin' : undefined} />
                  {t(rotatingDevice ? '切换中…' : '切换设备指纹')}
                </button>
              </div>
              {deviceNotice && <p className="settings-hint" role="status">{deviceNotice}</p>}
            </div>
          </section>
        )}
      </div>
      <fieldset className="settings-card settings-preferences" disabled={saving} hidden={section === 'appearance' || section === 'network'}>
        <div className="settings-group" hidden={section !== 'playback'}>
          <span className="settings-label">{t("播放与缓存")}</span>
          <label className="proxy-switch-row"><input type="checkbox" checked={settings.cache_next_episode !== false} onChange={event => update('cache_next_episode', event.target.checked)} /><span className="proxy-switch-text">{t("缓存后续 2 集")}<em>{t("开始播放后最多预取接下来两集可在线播放的分集，减少连续切集等待；会使用网络流量。")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" checked={settings.compat_mode !== false} onChange={event => update('compat_mode', event.target.checked)} /><span className="proxy-switch-text">{t("自动兼容模式")}<em>{t("无法解码时尝试转码播放，解决部分黑屏有声问题。")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("跨季自动连播")} checked={settings.auto_next_season === true} onChange={event => update('auto_next_season', event.target.checked)} /><span className="proxy-switch-text">{t("跨季自动连播")}<em>{t("默认关闭。播完当前季最后一集时，自动查询官方系列剧并续播下一季；下一季待上线时会弹出提示。")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("播放页关灯模式")} checked={settings.lights_off_mode === true} onChange={event => update('lights_off_mode', event.target.checked)} /><span className="proxy-switch-text">{t("播放页关灯模式")}<em>{t("默认关闭。勾选立即生效：在播放页显示关灯／开灯按钮，可一键压暗周围界面、聚焦视频画面；取消勾选即隐藏该按钮。")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("缓存时后台预转码")} checked={settings.background_compat_transcode === true} onChange={event => update('background_compat_transcode', event.target.checked)} /><span className="proxy-switch-text">{t("缓存时后台预转码")}<em>{t("默认关闭。勾选立即生效：配合“缓存后续 2 集”，播放当前集时在后台把后续分集提前转为 H.264 兼容格式，切集直接播放（单任务低占用，不抢当前集）。")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("看完自动删除")} checked={settings.auto_delete_watched === true} onChange={event => {
            if (event.target.checked) setConfirmAutoDelete(true);
            else update('auto_delete_watched', false);
          }} /><span className="proxy-switch-text">{t("看完自动删除")}<em>{t("看完一集后，将永久删除该集已下载的视频、在线播放缓存和转码缓存。需要时可重新下载。")}</em></span></label>
        </div>
        <div className="settings-group" hidden={section !== 'playback'}>
          <span className="settings-label">{t("系统托盘与后台常驻")}</span>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("关闭主窗口时最小化到系统托盘")} checked={settings.minimize_to_tray === true} onChange={event => update('minimize_to_tray', event.target.checked)} /><span className="proxy-switch-text">{t("关闭主窗口时最小化到系统托盘")}<em>{t("默认关闭。开启后在系统托盘常驻图标，点击关闭按钮将隐藏到托盘并支持快速切换隐身小窗与老板键；可在托盘菜单彻底退出。")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("隐藏到托盘时自动暂停播放")} checked={settings.tray_pause_on_hide !== false} disabled={settings.minimize_to_tray !== true} onChange={event => update('tray_pause_on_hide', event.target.checked)} /><span className="proxy-switch-text">{t("隐藏到托盘时自动暂停播放")}<em>{t("默认开启。窗口隐藏到系统托盘时自动暂停视频播放，避免后台继续出声。")}</em></span></label>
        </div>
        <div className="settings-group" hidden={section !== 'playback'}>
          <span className="settings-label">{t("弹幕按钮设置")}</span>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("显示弹幕按钮")} checked={settings.show_danmaku_controls !== false} onChange={event => update('show_danmaku_controls', event.target.checked)} /><span className="proxy-switch-text">{t("显示弹幕按钮")}<em>{t("更改立即生效。关闭时隐藏弹幕及弹幕设置按钮，并停用弹幕；再次开启会恢复原有弹幕偏好。")}</em></span></label>
          <SoftStatusBars active={settings.show_danmaku_controls !== false} values={[48, 76, 62, 88, 70, 94, 80]} />
        </div>
        <div className="settings-group" hidden={section !== 'playback'}>
          <label className="settings-label" htmlFor="danmaku-source">{t("弹幕来源")}</label>
          <select id="danmaku-source" className="input-field select-field" value={danmakuSource} onChange={event => writeDanmakuSource(event.target.value)}>
            <option value="official">{t("时间轴弹幕")}</option><option value="comments">{t("本集评论（备用）")}</option>
          </select>
          <p className="settings-hint">{t("切换立即生效，仅请求所选来源。时间轴弹幕跟随视频进度；本集评论依次展示，与视频时间无对应。两种来源共用显示偏好。")}</p>
        </div>
        {window.electronAPI?.setMousePassthroughKey && <div className="settings-group" hidden={section !== 'playback'}>
          <span className="settings-label">{t('鼠标穿透快捷键')}</span>
          <div className="shortcut-settings-row boss-key-row">
            <button type="button" className={`btn btn-outline shortcut-record boss-key-input${passthroughRecording ? ' is-recording' : ''}`}
              aria-label={t('鼠标穿透快捷键')} disabled={passthroughSaving} aria-pressed={passthroughRecording}
              onClick={() => { setPassthroughRecording(!passthroughRecording); setPassthroughErr(''); setPassthroughMsg(''); }}
              onKeyDown={recordPassthroughKey}
              onKeyUp={event => { if (passthroughCapturedKey.current === (event.code || event.key)) { event.preventDefault(); passthroughCapturedKey.current = null; } }}
              onBlur={() => { setPassthroughRecording(false); passthroughCapturedKey.current = null; }}>
              {t(passthroughRecording ? '请按组合键…' : formatHotkeyLabel(passthroughKey) || '未设置')}
            </button>
            <button type="button" className="btn btn-outline btn-sm" disabled={passthroughSaving} onClick={() => savePassthroughKey(passthroughKey)}>
              {t(passthroughSaving ? '保存中…' : '保存')}
            </button>
            {passthroughKey && <button type="button" className="btn btn-outline btn-sm" disabled={passthroughSaving} onClick={() => savePassthroughKey('')}>
              {t('停用')}
            </button>}
          </div>
          <p className="settings-hint">{t('开启鼠标穿透后，窗口会置顶并让鼠标操作直接点到下层应用；按此快捷键或在系统托盘菜单即可恢复。')}</p>
          {passthroughErr && <p className="appearance-error" role="alert">{t(passthroughErr)}</p>}
          {passthroughMsg && <p className="settings-hint" role="status">{t(passthroughMsg)}</p>}
        </div>}
        {window.electronAPI?.saveTastePreferences && <div className="settings-group" hidden={section !== 'playback'}>
          <span className="settings-label">{t('刷剧口味偏好')}</span>
          <label className="settings-hint" htmlFor="taste-prefer-tags">{t('偏好的题材标签（逗号分隔，优先推荐）')}</label>
          <input id="taste-prefer-tags" type="text" className="input-field" value={tastePrefer}
            placeholder={t('例如：甜宠，战神，逆袭')} onChange={event => setTastePrefer(event.target.value)} />
          <label className="settings-hint" htmlFor="taste-block-tags">{t('屏蔽的题材标签（逗号分隔，自动隐藏）')}</label>
          <input id="taste-block-tags" type="text" className="input-field" value={tasteBlock}
            placeholder={t('例如：虐恋，悬疑')} onChange={event => setTasteBlock(event.target.value)} />
          <div className="diagnostics-actions">
            <button type="button" className="btn btn-outline btn-sm" disabled={tasteSaving} onClick={() => saveTaste()}>
              {t(tasteSaving ? '保存中…' : '保存偏好')}
            </button>
            <button type="button" className="btn btn-outline btn-sm" disabled={tasteSaving || !(settings.disliked_series_ids?.length > 0)} onClick={() => saveTaste({ clearDisliked: true })}>
              {t('清空不感兴趣')}{settings.disliked_series_ids?.length > 0 ? ` (${settings.disliked_series_ids.length})` : ''}
            </button>
          </div>
          <p className="settings-hint">{t('仅影响沉浸刷剧的推荐顺序和屏蔽列表，保存在本机。')}</p>
          {tasteMsg && <p className="settings-hint" role="status">{t(tasteMsg)}</p>}
        </div>}
        <div className="settings-group" hidden={section !== 'downloads'}>
          <label className="settings-label">{t("下载目录")}</label>
          <div className="folder-row">
            <input
              type="text"
              className="input-field"
              aria-label={t("下载目录")}
              value={settings.root || ''}
              onChange={(e) => update('root', e.target.value, { defer: true })}
              onBlur={() => void flushPendingSave()}
              placeholder={t("选择下载保存目录")}
            />
            <button className="btn btn-outline" onClick={selectFolder}>
              <Folder size={16} />{t("选择文件夹")}</button>
          </div>
          <p className="settings-hint">{t("文件将保存到 ")}<code>{t("下载目录/红果短剧/剧名/")}</code>{t(" 下")}</p>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("普通下载保存整剧资料")} checked={settings.download_metadata === true}
            onChange={event => update('download_metadata', event.target.checked)} /><span className="proxy-switch-text">{t("普通下载保存整剧资料")}<em>{t("自动随视频保存封面、简介和 tvshow.nfo，不生成分集 NFO。可将下载目录设为已挂载的 NAS，程序会自动建剧名文件夹。普通下载仍遵循看完自动删除设置。")}</em></span></label>
        </div>

        <div className="settings-group" hidden={section !== 'downloads'}>
          <label className="settings-label">{t("文件命名规则")}</label>
          <div className="preset-row">
            {FORMAT_PRESETS.map((p) => (
              <button
                key={p.value}
                className={`btn-chip ${settings.name_format === p.value ? 'btn-chip-primary' : ''}`}
                onClick={() => update('name_format', p.value)}
              >
                {t(p.label)}
              </button>
            ))}
          </div>
          <input
            type="text"
            className="input-field mt8"
            aria-label={t("文件命名规则")}
            value={settings.name_format || ''}
            onChange={(e) => update('name_format', e.target.value, { defer: true })}
            onBlur={() => void flushPendingSave()}
          />
          <p className="settings-hint">{t("可用变量：")}<code>{t("设置") === 'Settings' ? 'series_title' : t("剧名")}</code> · <code>{t("设置") === 'Settings' ? 'vid_index' : t("集数")}</code>{t("（如 001）· ")}<code>{t("设置") === 'Settings' ? 'ep_title' : t("标题")}</code>{t("。每集保留独立集号，避免同名覆盖。")}</p>
        </div>

        <div className="settings-group" hidden={section !== 'downloads'}>
          <label className="settings-label" htmlFor="default-download-quality">{t("默认下载清晰度")}</label>
          <select id="default-download-quality" className="input-field select-field"
            value={normalizeSavedDownloadQuality(settings.download_quality)} aria-describedby="default-download-quality-hint"
            onChange={(event) => update('download_quality', event.target.value)}>
            {DOWNLOAD_QUALITY_OPTIONS.map(quality => <option key={quality} value={quality}>{t(downloadQualityLabel(quality))}</option>)}
          </select>
          <label className="proxy-switch-row">
            <input type="checkbox" aria-label={t("所选清晰度不可用时允许自动降级")}
              checked={settings.download_allow_lower_quality !== false}
              disabled={normalizeSavedDownloadQuality(settings.download_quality) === 'auto'}
              onChange={(event) => update('download_allow_lower_quality', event.target.checked)} />
            <span className="proxy-switch-text">{t("所选清晰度不可用时允许自动降级")}<em>{t("关闭后仅下载所选或更高清晰度，不可用时任务失败而不会自动降级。")}</em></span>
          </label>
          <p className="settings-hint" id="default-download-quality-hint">
            {t(settings.download_allow_lower_quality === false && normalizeSavedDownloadQuality(settings.download_quality) !== 'auto'
              ? '自动保存并用于新建下载任务，也可在下载时单独选择。已关闭自动降级：仅下载所选或更高清晰度，不可用时任务失败；已有文件不自动删除或覆盖。'
              : '自动保存并用于新建下载任务，也可在下载时单独选择。红果片源所选清晰度不可用或下载失败时，自动尝试更低清晰度，并在下载管理中提示；已有文件不自动删除或覆盖。')}
          </p>
        </div>

        <div className="settings-group" hidden={section !== 'downloads'}>
          <label className="settings-label" htmlFor="default-download-codec">{t("下载编码统一")}</label>
          <select id="default-download-codec" className="input-field select-field"
            value={['h264', 'hevc', 'auto'].includes(settings.download_codec) ? settings.download_codec : 'h264'}
            aria-describedby="default-download-codec-hint"
            onChange={(event) => update('download_codec', event.target.value)}>
            <option value="h264">{t("统一 H.264（推荐，支持全集无损合并与广泛兼容）")}</option>
            <option value="hevc">{t("统一 HEVC（H.265，体积更小，支持全集无损合并）")}</option>
            <option value="auto">{t("自动（保持片源原编码，不额外转码）")}</option>
          </select>
          <p className="settings-hint" id="default-download-codec-hint">{t("默认统一为 H.264：优先直下目标编码片源，仅当个别分集编码不一致时自动本地补转，避免同剧混杂 H.264 与 HEVC 导致无法无损合并。Windows/Linux 内置组件默认仅含 H.264 编码器，如选「统一 HEVC」遇非 HEVC 片源需切换为统一 H.264 或关闭编码统一。")}</p>
        </div>

        {(() => {
          const navPlatform = typeof navigator !== 'undefined' ? String(navigator.platform || '').toLowerCase() : '';
          const platform = window.electronAPI?.platform || (navPlatform.includes('mac') ? 'darwin' : navPlatform.includes('linux') ? 'linux' : 'win32');
          const encoderValue = VALID_DOWNLOAD_ENCODERS.includes(settings.download_encoder) ? settings.download_encoder : 'auto';
          const gpuEnabled = encoderValue !== 'cpu';
          const encoderOptions = DOWNLOAD_ENCODER_CHOICES.filter(item => !item.platforms || item.platforms.includes(platform) || item.value === encoderValue);
          const availableHw = (hwDetectResult?.encoders || []).filter(item => item.h264 || item.hevc);
          return (
            <div className="settings-group" hidden={section !== 'downloads'}>
              <span className="settings-label">{t("下载显卡加速（GPU 编码）")}</span>
              <label className="proxy-switch-row">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t("开启下载显卡加速")}
                  checked={gpuEnabled}
                  onChange={event => {
                    const next = event.target.checked ? (lastGpuEncoder !== 'cpu' ? lastGpuEncoder : 'auto') : 'cpu';
                    if (next !== 'cpu') setLastGpuEncoder(next);
                    update('download_encoder', next);
                  }}
                />
                <span className="proxy-switch-text">
                  {t("开启下载显卡加速")}
                  <em>{t("勾选立即生效。开启后下载编码统一优先使用显卡硬件编码（支持 NVIDIA NVENC、AMD AMF、Apple VideoToolbox 等），不可用或出错时自动回退 CPU；关闭则仅使用 CPU 软件编码。")}</em>
                </span>
              </label>
              {gpuEnabled && (
                <div className="folder-row mt8">
                  <select
                    id="download-encoder"
                    className="input-field select-field"
                    aria-label={t("下载显卡编码器")}
                    aria-describedby="download-encoder-hint"
                    value={encoderValue}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (next !== 'cpu') setLastGpuEncoder(next);
                      update('download_encoder', next);
                    }}
                  >
                    {encoderOptions.map(item => {
                      const detected = hwDetectResult?.encoders?.find(e => e.id === item.value);
                      const suffix = detected
                        ? (detected.h264 || detected.hevc ? t(' · 可用') : t(' · 不可用'))
                        : '';
                      return <option key={item.value} value={item.value}>{t(item.label)}{suffix}</option>;
                    })}
                  </select>
                  {typeof window.electronAPI?.detectHardwareEncoders === 'function' && (
                    <button
                      type="button"
                      className="btn btn-outline"
                      disabled={hwDetecting}
                      onClick={() => detectEncoders(true)}
                    >
                      <RefreshCw size={15} className={hwDetecting ? 'spin' : ''} />
                      {t(hwDetecting ? '检测中…' : '检测显卡编码器')}
                    </button>
                  )}
                </div>
              )}
              <p className="settings-hint" id="download-encoder-hint">{t("切换立即生效并同步到下载管理顶部开关。如有多张显卡或驱动异常，可手动指定具体显卡编码器，或直接关闭开关退回 CPU 软编。")}</p>
              {hwDetectResult && (
                <p className="settings-hint" role="status">
                  {availableHw.length > 0
                    ? `${t("本机可用显卡编码器：")}${availableHw.map(item => `${item.label}（${[item.h264 && 'H.264', item.hevc && 'HEVC'].filter(Boolean).join(' / ')}）`).join('、')}`
                    : t("未检测到可用显卡硬件编码器，下载转码将自动使用 CPU 软件编码。")}
                </p>
              )}
              {hwDetectError && <p className="appearance-error" role="alert">{t(hwDetectError)}</p>}
              <label className="proxy-switch-row mt8">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t("播放兼容与 ByteVC2 转换使用显卡加速")}
                  checked={settings.fast_conversion === true}
                  onChange={event => update('fast_conversion', event.target.checked)}
                />
                <span className="proxy-switch-text">
                  {t("播放兼容与 ByteVC2 转换使用显卡加速")}
                  <em>{t("勾选立即生效。开启后在线兼容转码与 ByteVC2 解码后转换优先使用显卡加速，不支持时自动提示并回退 CPU（老电脑建议关闭）。")}</em>
                </span>
              </label>
            </div>
          );
        })()}

        <div className="settings-group" hidden={section !== 'downloads'}>
          <label className="settings-label">{t("最大并发下载数")}</label>
          {skin === 'soft' ? (
            <SoftKnob
              min={1}
              max={10}
              step={1}
              value={settings.max_concurrent || 3}
              recommendedRange={[3, 5]}
              ariaLabel={t("最大并发下载数")}
              onChange={val => update('max_concurrent', val)}
            />
          ) : (
            <select
              className="input-field select-field"
              aria-label={t("最大并发下载数")}
              value={settings.max_concurrent || 3}
              onChange={(e) => update('max_concurrent', parseInt(e.target.value, 10))}
            >
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                <option key={n} value={n}>{t(n)}{t(" 个同时下载")}</option>
              ))}
            </select>
          )}
          <p className="settings-hint">{t("同时下载 ")}<b><RollingNumber value={settings.max_concurrent || 3} /></b>{t(" 集（更改立即生效）。并发越高越快，但可能触发接口限流，建议 3~5。")}</p>
        </div>

        <div className="settings-group" hidden={section !== 'downloads'}>
          <label className="settings-label" htmlFor="max-concurrent-transcode">{t("最大并发编码数")}</label>
          <select
            id="max-concurrent-transcode"
            className="input-field select-field"
            aria-label={t("最大并发编码数")}
            value={Number(settings.max_concurrent_transcode) || 1}
            onChange={(e) => update('max_concurrent_transcode', parseInt(e.target.value, 10))}
          >
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>{t('{0} 个同时编码', [n])}</option>
            ))}
          </select>
          <p className="settings-hint">{t("下载编码统一同时运行的转码任务数（更改立即生效）。默认 1 个避免占用过高；配置较高可调至 2~4。")}</p>
        </div>

        <div className="settings-group" hidden={section !== 'downloads'}>
          <span className="settings-label">{t("缓存管理")}</span>
          <div className="cache-summary-row">
            <div className="cache-summary-main">
              <span className="cache-summary-label">{t("当前缓存占用")}</span>
              <strong className="cache-summary-size">{cacheLoading ? t("正在统计…") : formatCacheBytes(cacheStatus.totalBytes)}</strong>
            </div>
            <div className="cache-summary-actions">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={cacheLoading || !!cacheClearing}
                onClick={loadCacheStatus}
              >
                <RefreshCw size={14} className={cacheLoading ? 'spin' : ''} />
                {t("刷新")}
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={cacheLoading || !!cacheClearing || cacheStatus.totalBytes === 0}
                onClick={() => handleClearCache('all')}
              >
                <Trash2 size={14} />
                {t(cacheClearing === 'all' ? '清理中…' : '清理全部缓存')}
              </button>
            </div>
          </div>
          <div className="cache-category-list">
            {CACHE_CATEGORY_META.map(meta => {
              const item = cacheStatus.categories.find(entry => entry.id === meta.id) || { id: meta.id, bytes: 0, files: 0 };
              const clearingThis = cacheClearing === meta.id;
              return (
                <div className="cache-category-item" key={meta.id}>
                  <div className="cache-category-info">
                    <span className="cache-category-title">{t(meta.label)}</span>
                    <span className="settings-hint">{t(meta.desc)}</span>
                  </div>
                  <div className="cache-category-meta">
                    <span className="cache-category-size">
                      {formatCacheBytes(item.bytes)}
                      {item.files > 0 ? ` · ${t('{0} 个文件', [item.files])}` : ''}
                    </span>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={cacheLoading || !!cacheClearing || item.bytes === 0}
                      onClick={() => handleClearCache(meta.id)}
                    >
                      {t(clearingThis ? '清理中…' : '清理')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="settings-hint">{t("清理缓存不会删除已下载视频、观看记录、账号登录态或软件设置；部分运行中的浏览器缓存文件将在重启后完全释放。")}</p>
          {cacheNotice && <p className="settings-hint cache-status-ok" role="status">{cacheNotice}</p>}
          {cacheError && <p className="alert alert-error" role="alert">{t(cacheError)}</p>}
        </div>


        <div className="settings-group" hidden={section !== 'updates'}>
          <span className="settings-label">{t("追剧提醒")}</span>
          <label className="proxy-switch-row"><input type="checkbox" checked={settings.watch_updates_enabled !== false} onChange={event => update('watch_updates_enabled', event.target.checked)} /><span className="proxy-switch-text">{t("自动检查新集")}<em>{t("应用运行期间，每部剧约 6 小时检查一次；列表较多时分批检查")}</em></span></label>
          <label className="proxy-switch-row"><input type="checkbox" checked={settings.watch_notifications_enabled === true} onChange={event => update('watch_notifications_enabled', event.target.checked)} /><span className="proxy-switch-text">{t("发送系统通知")}<em>{t("默认关闭。开启后还需允许 macOS 通知；关闭不影响观看记录红点")}</em></span></label>
          <SoftStatusBars active={settings.watch_updates_enabled !== false} values={[36, 58, 72, 64, 88, 78, 90]} />
        </div>

        {preview ? <>
        <div className="settings-group" hidden={section !== 'updates'}>
          <span className="settings-label">{t("独立预览")}</span>
          <p className="settings-hint">{t("预览数据独立保存，不接收正式版更新，不会覆盖已安装的红果短剧。")}</p>
        </div>
        </> : <>
        <div className="settings-group" hidden={section !== 'updates'}>
          <span className="settings-label">{t("检测更新")}</span>
          <label className="proxy-switch-row"><input type="checkbox" aria-label={t("自动检测更新")} checked={settings.app_updates_enabled !== false} onChange={event => update('app_updates_enabled', event.target.checked)} /><span className="proxy-switch-text">{t("自动检测更新")}<em>{t("启动时及运行期间每 6 小时检查新版。支持应用内更新的版本会自动下载，并在播放和任务空闲时安装、重启。")}</em></span></label>
          <div className="update-concurrency-field">
            <div className="update-concurrency-row">
              <div className="update-concurrency-info">
                <label className="update-concurrency-label" htmlFor="app-update-concurrency">{t("更新下载并发线程")}</label>
                <span className="settings-hint">{t("应用内更新多线程并发数（切换立即生效，默认 4 线程；不支持时自动切换单连接）。")}</span>
              </div>
              <select
                id="app-update-concurrency"
                className="input-field select-field update-concurrency-select"
                aria-label={t("更新下载并发线程")}
                value={Number(settings.app_update_concurrency) || 4}
                onChange={(e) => update('app_update_concurrency', parseInt(e.target.value, 10))}
              >
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>{n === 1 ? t("1 线程（单连接）") : `${n} ${t("线程并发")}`}</option>
                ))}
              </select>
            </div>
          </div>
          <button type="button" className="btn btn-outline" disabled={settings.app_updates_enabled === false} onClick={() => window.dispatchEvent(new CustomEvent('hongguo-check-app-update'))}><RefreshCw size={15} />{t("检查更新")}</button>
          <p className="settings-hint">{t("可重新打开更新窗口、查看下载进度或立即重启更新。关闭后不再自动检测与下载更新。")}</p>
        </div>
        </>}


      </fieldset>
        {!proxyOpen && (saving || saved) && !saveError && (
          <div className={`dm-toast ${saving ? 'dm-toast-info' : 'dm-toast-success'}`} role="status" onClick={() => setSaved(false)}>
            {saving ? t('正在保存…') : <><Check size={14} />{t(" 已自动保存")}</>}
          </div>
        )}
        {saveError && !proxyOpen && (
          <div className="alert alert-error settings-save-alert" role="alert">
            <span>{t(saveError)}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => void flushPendingSave()}>{t("重试保存")}</button>
          </div>
        )}
      </div>
      </div>

      {confirmAutoDelete && (
        <div className="player-confirm-mask" onClick={() => setConfirmAutoDelete(false)}>
          <div className="player-confirm settings-auto-delete-confirm" role="dialog" aria-modal="true" aria-labelledby="settings-auto-delete-title" tabIndex={-1} onClick={event => event.stopPropagation()}>
            <div className="player-confirm-title" id="settings-auto-delete-title">{t("开启看完自动删除")}</div>
            <p className="player-confirm-msg">{t("看完一集后，将永久删除该集已下载的视频、在线播放缓存和转码缓存。需要时可重新下载。")}</p>
            <div className="player-confirm-foot">
              <button type="button" className="btn btn-outline" onClick={() => setConfirmAutoDelete(false)}>{t("取消")}</button>
              <button type="button" className="btn btn-danger-solid" onClick={() => {
                setConfirmAutoDelete(false);
                update('auto_delete_watched', true);
              }}>{t("开启自动删除")}</button>
            </div>
          </div>
        </div>
      )}
      {proxyOpen && proxyDraft && (
        <div className="proxy-modal-mask" onClick={() => !saving && closeProxy()}>
          <div className="proxy-modal" role="dialog" aria-modal="true" aria-label={t("网络代理设置")} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="proxy-modal-head">
              <div className="proxy-modal-title">
                <Globe size={18} />
                <span>{t("网络代理设置")}</span>
              </div>
              <button className="icon-btn" title={t("关闭")} disabled={saving} onClick={closeProxy}>
                <X size={16} />
              </button>
            </div>

            <fieldset className="proxy-modal-body" disabled={saving}>
              <label className="proxy-switch-row">
                <input
                  type="checkbox"
                  checked={proxyDraft.proxy_enabled}
                  onChange={(e) => patchDraft('proxy_enabled', e.target.checked)}
                />
                <span className="proxy-switch-text">{t("启用代理")}<em>{t("关闭时代理不生效，所有请求直连")}</em>
                </span>
              </label>

              <div className={`proxy-fields ${proxyDraft.proxy_enabled ? '' : 'proxy-fields-disabled'}`}>
                <div className="settings-group">
                  <label className="settings-label">{t("代理模式")}</label>
                  <div className="proxy-mode-list">
                    {PROXY_MODES.map((m) => (
                      <label
                        key={m.value}
                        className={`proxy-mode-item ${mode === m.value ? 'active' : ''}`}
                      >
                        <input
                          type="radio"
                          name="proxy_mode"
                          value={m.value}
                          checked={mode === m.value}
                          disabled={!proxyDraft.proxy_enabled}
                          onChange={() => patchDraft('proxy_mode', m.value)}
                        />
                        <span className="proxy-mode-body">
                          <b>{t(m.label)}</b>
                          <em>{t(m.desc)}</em>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                {mode === 'custom' && (
                  <div className="settings-group">
                    <label className="settings-label">{t("代理地址")}</label>
                    <div className="proxy-host-row">
                      <input
                        type="text"
                        className="input-field"
                        aria-label={t("代理服务器地址")}
                        placeholder="127.0.0.1"
                        value={proxyDraft.proxy_host}
                        disabled={!proxyDraft.proxy_enabled}
                        onChange={(e) => patchDraft('proxy_host', e.target.value)}
                      />
                      <span className="proxy-colon">:</span>
                      <input
                        type="number"
                        className="input-field proxy-port"
                        aria-label={t("代理端口")}
                        placeholder="7890"
                        min="1"
                        max="65535"
                        value={proxyDraft.proxy_port}
                        disabled={!proxyDraft.proxy_enabled}
                        onChange={(e) => patchDraft('proxy_port', e.target.value)}
                      />
                    </div>
                    <div className="preset-row mt8">
                      {PORT_PRESETS.map((p) => (
                        <button
                          key={p.port}
                          type="button"
                          className="btn-chip"
                          disabled={!proxyDraft.proxy_enabled}
                          onClick={() => patchDraft('proxy_port', p.port)}
                        >
                          {t(p.label)} {t(p.port)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {mode === 'custom' && (
                  <div className="settings-group">
                    <label className="settings-label">{t("代理认证（可选）")}</label>
                    <div className="proxy-auth-row">
                      <input
                        type="text"
                        className="input-field"
                        aria-label={t("代理用户名")}
                        placeholder={t("用户名")}
                        autoComplete="off"
                        value={proxyDraft.proxy_username}
                        disabled={!proxyDraft.proxy_enabled}
                        onChange={(e) => patchDraft('proxy_username', e.target.value)}
                      />
                      <input
                        type="password"
                        className="input-field"
                        aria-label={t("代理密码")}
                        placeholder={t(settings.proxy_password_set ? '已保存，留空表示不修改' : '密码')}
                        autoComplete="new-password"
                        value={proxyDraft.proxy_password}
                        disabled={!proxyDraft.proxy_enabled}
                        onChange={(e) => {
                          patchDraft('proxy_password', e.target.value);
                          if (e.target.value) patchDraft('clear_proxy_password', false);
                        }}
                      />
                    </div>
                    <p className="settings-hint">{t(proxyDraft.clear_proxy_password ? '保存后将清除已保存的密码。' : settings.proxy_password_set ? '已保存密码。输入新密码可替换；留空则保持不变。' : '代理无需认证时留空即可')}</p>
                    {settings.proxy_password_set && <button type="button" className="btn btn-outline" disabled={!proxyDraft.proxy_enabled} onClick={() => { patchDraft('proxy_password', ''); patchDraft('clear_proxy_password', true); }}>{t("清除已保存密码")}</button>}
                  </div>
                )}
              </div>

              <p className="settings-hint">{t("测试仅检查接口与下载访问红果官网的连接，不代表发现页等浏览器请求的代理状态。")}</p>
              {testResult && (
                <div className={`proxy-test-result ${testResult.success ? 'ok' : 'fail'}`}>
                  {testResult.success ? <Check size={15} /> : <AlertCircle size={15} />}
                  <span>
                    {t(testResult.success ? testResult.message : testResult.error)}
                    {testResult.success && testResult.via ? t(' · 经由 {0}', [testResult.via === '(直连)' ? t('(直连)') : testResult.via]) : ''}
                  </span>
                </div>
              )}
              {saveError && <p className="alert alert-error" role="alert">{t(saveError)}</p>}
            </fieldset>

            <div className="proxy-modal-foot">
              <button className="btn btn-outline" onClick={runTest} disabled={testing || saving}>
                <RefreshCw size={15} />
                {t(testing ? '测试中...' : '测试连接')}
              </button>
              <div className="proxy-foot-right">
                <button className="btn btn-outline" disabled={saving} onClick={closeProxy}>{t("取消")}</button>
                <button className="btn btn-primary" disabled={saving} onClick={applyProxy}>
                  <Check size={15} />
                  {t(saving ? '正在保存…' : '保存并生效')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


export default SettingsPage;
