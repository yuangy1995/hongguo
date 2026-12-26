import { t, useLanguage } from '../i18n';
import React, { useEffect, useRef, useState } from 'react';
import useDialogKeyboard from './useDialogKeyboard';
import {
  ChevronDown, RefreshCw, Shield, Upload, Download, Check, AlertCircle, Copy, X,
  Edit3, ExternalLink, Trash2, Sparkles,
} from './icons';
import './SourcePackSettings.css';

const DEFAULT_SOURCE_ORDER = ['openhongguo', 'sdk', 'app', 'web', 'app_race'];
const DEFAULT_DISABLED_SOURCES = ['app_race'];
const DEFAULT_HUB_URL = 'https://jaoktom.cv/';

const OVERRIDE_SOURCE_LABELS = {
  'ai-heal': 'AI 自检修复',
  'community-import': '社区导入',
  'local-agent': '本机 AI 助手',
  manual: '自定义方案',
};

const FALLBACK_TEMPLATE_JSON = JSON.stringify({
  label: '我的自定义策略',
  summary: '调整取源优先级或请求参数',
  routes: [
    { id: 'preload_current', enabled: true, order: 10, auth: 'v5', field21: 369 },
    { id: 'video_tab', enabled: true, order: 20, auth: 'player' },
  ],
}, null, 2);

function normalizeOrder(input) {
  const list = Array.isArray(input) ? input.filter(id => DEFAULT_SOURCE_ORDER.includes(id)) : [];
  const next = [];
  for (const id of list) if (!next.includes(id)) next.push(id);
  for (const id of DEFAULT_SOURCE_ORDER) if (!next.includes(id)) next.push(id);
  return next;
}

function normalizeDisabledList(input, order = DEFAULT_SOURCE_ORDER) {
  if (!Array.isArray(input)) return DEFAULT_DISABLED_SOURCES;
  const result = [];
  for (const id of input) {
    if (DEFAULT_SOURCE_ORDER.includes(id) && !result.includes(id)) {
      result.push(id);
    }
  }
  if (result.length >= DEFAULT_SOURCE_ORDER.length) {
    const keepId = normalizeOrder(order)[0];
    return result.filter(id => id !== keepId);
  }
  return result;
}

export function StrategyDiffList({ diff }) {
  if (!diff) return null;
  if (!diff.hasChanges || !diff.changes?.length) {
    return <p className="settings-hint">{t('与当前生效方案内容一致，无差异。')}</p>;
  }
  return (
    <ul className="strategy-diff-list">
      {diff.changes.map((item) => (
        <li key={item.id}>
          <span className={`strategy-diff-tag is-${item.type}`}>
            {t(item.type === 'added' ? '新增' : item.type === 'removed' ? '移除' : '变更')}
          </span>
          <code>{item.id}</code>
          <span className="strategy-diff-fields">
            {item.changedFields?.length ? item.changedFields.join(', ') : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

export default function SourcePackSettings({
  incomingDraft = null,
  onConsumeIncomingDraft = null,
  onOpenDiagnostics = null,
} = {}) {
  useLanguage();
  const api = window.electronAPI;
  const [status, setStatus] = useState(null);
  const [sourceOrder, setSourceOrder] = useState(DEFAULT_SOURCE_ORDER);
  const [disabledSources, setDisabledSources] = useState(DEFAULT_DISABLED_SOURCES);
  const [sdkAvailable, setSdkAvailable] = useState(true);
  const [orderReady, setOrderReady] = useState(false);
  const [testStates, setTestStates] = useState({});
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const pending = useRef(false);
  const orderSaving = useRef(false);

  // 工作区与自定义策略库
  const [workspace, setWorkspace] = useState(null);
  const [customStrategies, setCustomStrategies] = useState([]);

  // 自定义策略编辑器弹窗
  const [customOpen, setCustomOpen] = useState(false);
  const [customEditId, setCustomEditId] = useState('');
  const [customName, setCustomName] = useState('');
  const [customSummary, setCustomSummary] = useState('');
  const [customJson, setCustomJson] = useState('');
  const [customPreview, setCustomPreview] = useState(null);
  const [customBusy, setCustomBusy] = useState('');
  const [customError, setCustomError] = useState('');
  const [customNotice, setCustomNotice] = useState('');
  const [promptWithProbes, setPromptWithProbes] = useState(true);

  // 导入策略弹窗（含深链草稿）
  const [importOpen, setImportOpen] = useState(false);
  const [importInput, setImportInput] = useState('');
  const [importDraft, setImportDraft] = useState(null);
  const [importSaveToLibrary, setImportSaveToLibrary] = useState(true);
  const [importBusy, setImportBusy] = useState('');
  const [importError, setImportError] = useState('');

  // 分享/上传策略弹窗
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadTargetKey, setUploadTargetKey] = useState('active');
  const [uploadFileDraft, setUploadFileDraft] = useState(null);
  const [uploadLabel, setUploadLabel] = useState('');
  const [uploadSummary, setUploadSummary] = useState('');
  const [uploadState, setUploadState] = useState(null);
  const [uploadBusy, setUploadBusy] = useState('');
  const uploadCheckSeq = useRef(0);
  const lastDraftKeyRef = useRef('');

  const hubUrl = workspace?.hubUrl ? `${String(workspace.hubUrl).replace(/\/+$/, '')}/` : DEFAULT_HUB_URL;

  const refreshWorkspace = async () => {
    if (!api?.strategyGetWorkspace) return null;
    try {
      const res = await api.strategyGetWorkspace();
      if (res?.success) {
        setWorkspace(res);
        setCustomStrategies(Array.isArray(res.customStrategies) ? res.customStrategies : []);
        return res;
      }
    } catch {}
    return null;
  };

  const openOfficialHub = async () => {
    const targetUrl = `${hubUrl.replace(/\/+$/, '')}/#strategies`;
    if (api?.openExternalUrl) {
      const res = await api.openExternalUrl(targetUrl);
      if (res && !res.success && res.error) setError(res.error);
    } else {
      window.open(targetUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const openIncomingDraft = (draft) => {
    if (!draft) return;
    const dedupeKey = `${draft.receivedAt || ''}:${draft.fingerprint || draft.strategyId || draft.error || ''}`;
    if (dedupeKey && dedupeKey === lastDraftKeyRef.current && importOpen) return;
    lastDraftKeyRef.current = dedupeKey;
    setImportOpen(true);
    setImportInput('');
    setImportSaveToLibrary(true);
    if (draft.error) {
      setImportDraft(null);
      setImportError(draft.error);
    } else {
      setImportDraft(draft);
      setImportError('');
    }
  };

  useEffect(() => {
    if (!incomingDraft?.draft) return;
    openIncomingDraft(incomingDraft.draft);
    onConsumeIncomingDraft?.();
  }, [incomingDraft?.ts]);

  useEffect(() => {
    let active = true;
    const unsubscribe = api?.onSourcePackStatus?.(next => {
      if (active) {
        setStatus(next);
        void refreshWorkspace();
      }
    });
    const unsubscribeDraft = api?.onStrategyDraftReceived?.(draft => {
      if (active && draft) openIncomingDraft(draft);
    });
    api?.getSourcePackStatus?.().then(next => {
      if (!active) return;
      if (!next?.success) throw new Error(next?.error || '动态取源状态读取失败');
      setStatus(next);
      if (next.error) setError(next.error);
    }).catch(failure => {
      if (active) setError(failure.message || '动态取源状态读取失败，请重启软件后重试。');
    });
    api?.getPlaybackSourceOrder?.().then(next => {
      if (!active) return;
      if (!next?.success) throw new Error(next?.error || '动态取源状态读取失败');
      const nextOrder = normalizeOrder(next.order);
      setSourceOrder(nextOrder);
      setDisabledSources(normalizeDisabledList(next.disabled, nextOrder));
      setSdkAvailable(next.availability?.sdk !== false);
      setOrderReady(true);
    }).catch(failure => {
      if (active) setError(failure.message || '动态取源状态读取失败');
    });
    api?.strategyGetPendingDraft?.().then(res => {
      if (active && res?.success && res.draft) openIncomingDraft(res.draft);
    }).catch(() => {});
    void refreshWorkspace();
    return () => { active = false; unsubscribe?.(); unsubscribeDraft?.(); };
  }, []);

  const run = async (kind, task, success) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(kind); setMessage(''); setError('');
    try {
      const result = await task();
      if (!result?.success) throw new Error(result?.error || '动态取源操作失败');
      setStatus(result.status || result);
      if (result.error) throw new Error(result.error);
      setMessage(success(result));
    } catch (failure) {
      setError(failure.message || '动态取源操作失败，请稍后重试');
    } finally {
      pending.current = false;
      setBusy('');
    }
  };

  const applyVerifiedStrategy = async ({ policy, source, label, saveAsCustom = false, customId = '', summary = '' }, { onDone, onError } = {}) => {
    if (!api?.strategyApplyOverride || !policy) return;
    setBusy('apply-override');
    setError('');
    setMessage('');
    try {
      const res = await api.strategyApplyOverride({ policy, source, label });
      if (!res?.success) throw new Error(res?.error || '应用临时取源方案失败');
      if (res.status) setStatus(res.status);
      if (saveAsCustom && api?.strategySaveCustom) {
        try {
          const saved = await api.strategySaveCustom({
            id: customId || undefined,
            name: label || '我的自定义策略',
            summary,
            policy,
            sandboxVerified: true,
            matchedRoute: res.playback?.matchedRoute || '',
            quality: res.playback?.quality || '',
          });
          if (saved?.success && Array.isArray(saved.customStrategies)) {
            setCustomStrategies(saved.customStrategies);
          }
        } catch {}
      }
      await refreshWorkspace();
      setMessage('已应用临时取源方案（可随时一键还原官方方案）。');
      onDone?.();
    } catch (failure) {
      const msg = failure?.message || '应用临时取源方案失败';
      if (onError) onError(msg);
      else setError(msg);
    } finally {
      setBusy('');
    }
  };

  const restoreOfficialPack = async () => {
    if (!api?.strategyRestoreOfficial || busy) return;
    await run(
      'restore-official',
      () => api.strategyRestoreOfficial(),
      () => '已还原官方签名策略包。',
    );
    await refreshWorkspace();
  };

  // 自定义策略编辑流程
  const openCustomEditor = async (existingItem = null) => {
    setCustomOpen(true);
    setCustomError('');
    setCustomNotice('');
    setCustomPreview(null);
    const ws = (await refreshWorkspace()) || workspace;
    if (existingItem) {
      setCustomEditId(existingItem.id);
      setCustomName(existingItem.name || '');
      setCustomSummary(existingItem.summary || '');
      setCustomJson(JSON.stringify({
        label: existingItem.name || '我的自定义策略',
        ...(existingItem.summary ? { summary: existingItem.summary } : {}),
        routes: existingItem.policy?.routes || [],
      }, null, 2));
    } else {
      setCustomEditId('');
      setCustomName('');
      setCustomSummary('');
      setCustomJson(ws?.active?.json || ws?.templateJson || FALLBACK_TEMPLATE_JSON);
    }
  };

  const closeCustomEditor = () => {
    setCustomOpen(false);
    setCustomError('');
    setCustomNotice('');
    setCustomPreview(null);
    setCustomBusy('');
  };

  const loadJsonIntoCustomEditor = (kind) => {
    setCustomError('');
    setCustomNotice('');
    setCustomPreview(null);
    if (kind === 'active') {
      setCustomJson(workspace?.active?.json || FALLBACK_TEMPLATE_JSON);
      setCustomNotice('已载入当前生效方案，可直接修改参数或线路顺序。');
    } else if (kind === 'official') {
      setCustomJson(workspace?.official?.json || FALLBACK_TEMPLATE_JSON);
      setCustomNotice('已载入官方方案作为参考起点。');
    } else if (kind === 'template') {
      setCustomJson(workspace?.templateJson || FALLBACK_TEMPLATE_JSON);
      setCustomNotice('已填入最简示例模板。');
    } else if (kind === 'format') {
      try {
        const cleaned = customJson.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
        const parsed = JSON.parse(cleaned);
        setCustomJson(JSON.stringify(parsed, null, 2));
        setCustomNotice('已整理排版格式。');
      } catch {
        setCustomError('当前内容格式不正确，无法整理排版。');
      }
    }
  };

  const copyPromptForExternalAi = async () => {
    if (!api?.strategyBuildExternalPrompt || customBusy) return;
    setCustomBusy('prompt');
    setCustomError('');
    setCustomNotice('');
    try {
      const res = await api.strategyBuildExternalPrompt({ includeProbes: promptWithProbes });
      if (!res?.success || !res.prompt) throw new Error(res?.error || '生成外部 AI 提示词失败');
      await navigator.clipboard.writeText(res.prompt);
      setCustomNotice(res.probeCount > 0
        ? t('已复制提示词（附带 {0} 条实时线路检测结果）。发送给任意外部 AI 后，把返回内容粘回下方即可验证。', [res.probeCount])
        : '已复制给外部 AI 的说明提示词。发送给任意 AI 后，把返回内容粘回下方即可验证。');
    } catch (failure) {
      setCustomError(failure?.message || '复制提示词失败');
    } finally {
      setCustomBusy('');
    }
  };

  const validateCustomJson = async () => {
    if (!api?.strategyParseImport || !customJson.trim()) {
      setCustomError('请先填写或粘贴策略内容');
      return null;
    }
    setCustomBusy('parse');
    setCustomError('');
    setCustomNotice('');
    try {
      const res = await api.strategyParseImport(customJson.trim());
      if (!res?.success) throw new Error(res?.error || '策略格式校验失败');
      if (!customName.trim() && res.label && res.label !== '手动导入策略') {
        setCustomName(res.label);
      }
      if (!customSummary.trim() && res.summary) {
        setCustomSummary(res.summary);
      }
      const nextPreview = { ...res, sandboxVerified: false, sandboxError: '', playback: null };
      setCustomPreview(nextPreview);
      return nextPreview;
    } catch (failure) {
      setCustomPreview(null);
      setCustomError(failure?.message || '策略格式校验失败');
      return null;
    } finally {
      setCustomBusy('');
    }
  };

  const testCustomInSandbox = async () => {
    if (!api?.strategyTestCandidate) return;
    let draft = customPreview;
    if (!draft?.policy) {
      draft = await validateCustomJson();
      if (!draft?.policy) return;
    }
    setCustomBusy('sandbox');
    setCustomError('');
    setCustomNotice('');
    try {
      const res = await api.strategyTestCandidate(draft.policy);
      if (!res?.success) throw new Error(res?.error || '试播验证失败');
      setCustomPreview(prev => ({
        ...(prev || draft),
        policy: res.normalizedPolicy || draft.policy,
        fingerprint: res.fingerprint || draft.fingerprint,
        shortFingerprint: res.shortFingerprint || draft.shortFingerprint,
        diff: res.diff || draft.diff,
        playback: res.playback || null,
        sandboxVerified: Boolean(res.ok),
        sandboxError: res.ok ? '' : (res.error || '未取得可播放视频流'),
      }));
    } catch (failure) {
      setCustomError(failure?.message || '试播验证失败');
    } finally {
      setCustomBusy('');
    }
  };

  const saveCustomOnly = async () => {
    if (!api?.strategySaveCustom || customBusy) return;
    let draft = customPreview;
    if (!draft?.policy) {
      draft = await validateCustomJson();
      if (!draft?.policy) return;
    }
    setCustomBusy('save');
    setCustomError('');
    setCustomNotice('');
    try {
      const name = customName.trim() || draft.label || '我的自定义策略';
      const res = await api.strategySaveCustom({
        id: customEditId || undefined,
        name,
        summary: customSummary.trim(),
        policy: draft.policy,
        sandboxVerified: Boolean(draft.sandboxVerified),
        matchedRoute: draft.playback?.matchedRoute || '',
        quality: draft.playback?.quality || '',
      });
      if (!res?.success) throw new Error(res?.error || '保存自定义方案失败');
      if (Array.isArray(res.customStrategies)) setCustomStrategies(res.customStrategies);
      if (res.item?.id) setCustomEditId(res.item.id);
      await refreshWorkspace();
      setMessage(['已保存自定义方案「{0}」，可在下方列表随时启用或分享。', [name]]);
      closeCustomEditor();
    } catch (failure) {
      setCustomError(failure?.message || '保存自定义方案失败');
    } finally {
      setCustomBusy('');
    }
  };

  const saveAndApplyCustom = async () => {
    if (!customPreview?.policy || !customPreview.sandboxVerified || customBusy || busy) return;
    const name = customName.trim() || customPreview.label || '我的自定义策略';
    await applyVerifiedStrategy({
      policy: customPreview.policy,
      source: 'manual',
      label: name,
      saveAsCustom: true,
      customId: customEditId,
      summary: customSummary.trim(),
    }, { onDone: closeCustomEditor, onError: setCustomError });
  };

  const deleteCustomStrategy = async (item) => {
    if (!api?.strategyDeleteCustom || busy) return;
    setBusy(`delete-${item.id}`);
    setError('');
    setMessage('');
    try {
      const res = await api.strategyDeleteCustom(item.id);
      if (!res?.success) throw new Error(res?.error || '删除自定义方案失败');
      setCustomStrategies(Array.isArray(res.customStrategies) ? res.customStrategies : []);
      await refreshWorkspace();
      setMessage(['已删除自定义方案「{0}」。', [item.name]]);
    } catch (failure) {
      setError(failure?.message || '删除自定义方案失败');
    } finally {
      setBusy('');
    }
  };

  // 导入策略流程
  const openImportModal = () => {
    setImportOpen(true);
    setImportError('');
    setImportSaveToLibrary(true);
    void refreshWorkspace();
  };

  const closeImportModal = () => {
    setImportOpen(false);
    setImportError('');
    setImportDraft(null);
    setImportInput('');
    lastDraftKeyRef.current = '';
    api?.strategyDismissPendingDraft?.().catch(() => {});
  };

  const parseImportText = async () => {
    if (!api?.strategyParseImport || !importInput.trim()) return;
    setImportBusy('parse');
    setImportError('');
    try {
      const res = await api.strategyParseImport(importInput.trim());
      if (!res?.success) throw new Error(res?.error || '解析策略内容失败');
      setImportDraft({ ...res, sandboxVerified: false });
    } catch (failure) {
      setImportDraft(null);
      setImportError(failure?.message || '解析策略内容失败');
    } finally {
      setImportBusy('');
    }
  };

  const pickImportFile = async () => {
    if (!api?.strategyPickImportFile) return;
    setImportBusy('file');
    setImportError('');
    try {
      const res = await api.strategyPickImportFile();
      if (res?.canceled) return;
      if (!res?.success) throw new Error(res?.error || '读取策略文件失败');
      setImportDraft({ ...res, sandboxVerified: false });
    } catch (failure) {
      setImportError(failure?.message || '读取策略文件失败');
    } finally {
      setImportBusy('');
    }
  };

  const testImportDraftInSandbox = async () => {
    if (!api?.strategyTestCandidate || !importDraft?.policy) return;
    setImportBusy('sandbox');
    setImportError('');
    try {
      const res = await api.strategyTestCandidate(importDraft.policy);
      if (!res?.success) throw new Error(res?.error || '试播验证失败');
      setImportDraft(prev => ({
        ...prev,
        policy: res.normalizedPolicy || prev.policy,
        fingerprint: res.fingerprint || prev.fingerprint,
        shortFingerprint: res.shortFingerprint || prev.shortFingerprint,
        diff: res.diff || prev.diff,
        playback: res.playback || null,
        sandboxVerified: Boolean(res.ok),
        sandboxError: res.ok ? '' : (res.error || '未取得可播放视频流'),
      }));
    } catch (failure) {
      setImportError(failure?.message || '试播验证失败');
    } finally {
      setImportBusy('');
    }
  };

  // 上传分享流程
  const resolveUploadTarget = (key, wsOverride = null, fileDraftOverride = undefined) => {
    const ws = wsOverride || workspace;
    const savedList = Array.isArray(ws?.customStrategies) ? ws.customStrategies : customStrategies;
    const fileDraft = fileDraftOverride !== undefined ? fileDraftOverride : uploadFileDraft;
    if (key === 'file') {
      if (!fileDraft?.policy) return null;
      return {
        key: 'file',
        name: fileDraft.label || '本地策略文件',
        sourceBadge: '本地文件',
        summary: fileDraft.summary || '',
        policy: fileDraft.policy,
        shortFingerprint: fileDraft.shortFingerprint || '',
        routeCount: fileDraft.policy?.routes?.length || 0,
      };
    }
    if (key.startsWith('custom:')) {
      const id = key.slice('custom:'.length);
      const hit = savedList.find(item => item.id === id);
      if (!hit) return null;
      return {
        key,
        name: hit.name,
        sourceBadge: '自定义方案',
        summary: hit.summary || '',
        policy: hit.policy,
        shortFingerprint: hit.shortFingerprint || '',
        routeCount: hit.routeCount || hit.policy?.routes?.length || 0,
      };
    }
    const activeInfo = ws?.active;
    const currentOverride = status?.localOverride;
    const activeName = currentOverride
      ? (currentOverride.label || OVERRIDE_SOURCE_LABELS[currentOverride.source] || '临时取源方案')
      : (activeInfo?.label || (status?.revision ? `官方策略包 v${status.revision}` : '官方策略包'));
    return {
      key: 'active',
      name: activeName,
      sourceBadge: currentOverride ? (OVERRIDE_SOURCE_LABELS[currentOverride.source] || '临时方案') : '官方策略包',
      summary: '',
      policy: activeInfo?.policy?.routes?.length ? activeInfo.policy : null,
      shortFingerprint: activeInfo?.shortFingerprint || status?.effectiveShortFingerprint || '',
      routeCount: activeInfo?.routeCount || activeInfo?.policy?.routes?.length || 0,
      isUnmodifiedOfficial: !currentOverride,
    };
  };

  const inspectUploadTarget = async (target) => {
    const seq = ++uploadCheckSeq.current;
    setUploadState(null);
    if (!api?.strategyCheckDuplicate) return;
    if (!target || (target.key === 'file' && !target.policy)) {
      setUploadBusy('');
      return;
    }
    setUploadBusy('check');
    try {
      const res = await api.strategyCheckDuplicate({
        ...(target.policy ? { policy: target.policy } : {}),
        label: target.name,
        summary: target.summary,
      });
      if (seq !== uploadCheckSeq.current) return;
      setUploadState(res);
    } catch (failure) {
      if (seq !== uploadCheckSeq.current) return;
      setUploadState({ success: false, error: failure?.message || '检查社区重复方案失败' });
    } finally {
      if (seq === uploadCheckSeq.current) setUploadBusy('');
    }
  };

  const openUploadModal = async (preferredKey = '') => {
    setUploadOpen(true);
    setUploadFileDraft(null);
    setUploadState(null);
    const ws = (await refreshWorkspace()) || workspace;
    const savedList = Array.isArray(ws?.customStrategies) ? ws.customStrategies : customStrategies;
    const defaultKey = preferredKey
      || (status?.localOverride ? 'active' : (savedList[0] ? `custom:${savedList[0].id}` : 'active'));
    setUploadTargetKey(defaultKey);
    const target = resolveUploadTarget(defaultKey, ws, null);
    setUploadLabel(target?.isUnmodifiedOfficial ? '' : (target?.name || ''));
    setUploadSummary(target?.summary || '');
    await inspectUploadTarget(target);
  };

  const selectUploadTarget = async (nextKey) => {
    setUploadTargetKey(nextKey);
    const target = resolveUploadTarget(nextKey);
    setUploadLabel(target?.isUnmodifiedOfficial ? '' : (target?.name || ''));
    setUploadSummary(target?.summary || '');
    await inspectUploadTarget(target);
  };

  const pickUploadFile = async () => {
    if (!api?.strategyPickImportFile) return;
    setUploadBusy('file');
    try {
      const res = await api.strategyPickImportFile();
      if (res?.canceled) {
        setUploadBusy('');
        return;
      }
      if (!res?.success) {
        setUploadState({ success: false, error: res?.error || '读取策略文件失败' });
        setUploadBusy('');
        return;
      }
      setUploadFileDraft(res);
      setUploadTargetKey('file');
      setUploadLabel(res.label || '');
      setUploadSummary(res.summary || '');
      const target = resolveUploadTarget('file', null, res);
      await inspectUploadTarget(target);
    } catch (failure) {
      setUploadState({ success: false, error: failure?.message || '读取策略文件失败' });
      setUploadBusy('');
    }
  };

  const runStrategyUpload = async () => {
    if (!api?.strategyUpload) return;
    const target = resolveUploadTarget(uploadTargetKey);
    if (uploadTargetKey === 'file' && !target?.policy) {
      setUploadState({ success: false, error: '请先选择要分享的本地策略文件' });
      return;
    }
    setUploadBusy('upload');
    try {
      const res = await api.strategyUpload({
        ...(target?.policy ? { policy: target.policy } : {}),
        label: uploadLabel.trim(),
        summary: uploadSummary.trim(),
      });
      setUploadState(prev => ({ ...prev, ...res, uploaded: Boolean(res?.success) }));
    } catch (failure) {
      setUploadState(prev => ({ ...prev, success: false, error: failure?.message || '分享策略失败' }));
    } finally {
      setUploadBusy('');
    }
  };

  const copySanitizedJson = async (text) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setMessage('已复制去隐私后的策略内容。');
    } catch {
      setError('复制到剪贴板失败，请手动复制。');
    }
  };

  useDialogKeyboard(customOpen || importOpen || uploadOpen, () => {
    if (uploadOpen) { setUploadOpen(false); return; }
    if (importOpen) { closeImportModal(); return; }
    if (customOpen) closeCustomEditor();
  }, '.strategy-modal');

  const override = status?.localOverride || null;
  const overrideSourceName = override ? (OVERRIDE_SOURCE_LABELS[override.source] || '临时方案') : '';
  const sourceLabel = override
    ? t('临时取源方案（{0}）', [t(overrideSourceName)])
    : t(status?.source === 'remote' ? '在线更新包' : '内置稳定包');
  const sourceDetails = {
    openhongguo: ['openhongguo 社区 SDK', '固定版本 Apache-2.0 本地 WASM，使用独立匿名设备档案'],
    sdk: ['SDK 取源', '调用官方 SDK helper；首次使用会自动注册匿名设备'],
    app_race: ['官方 App 多节点竞速', '多节点错峰竞速，节点超时或空流时自动切线'],
    app: ['官方 App 动态策略', '使用当前签名策略包里的官方请求入口、字段和签名族'],
    web: ['官网公开片源', '使用官网公开的完整 MP4 兜底，画质可能低于 App 片源'],
  };

  const savePreferences = async (nextOrder, nextDisabled, successMessage) => {
    if (!orderReady || orderSaving.current || busy) return;
    orderSaving.current = true;
    const normalizedOrder = normalizeOrder(nextOrder);
    const normalizedDisabled = normalizeDisabledList(nextDisabled, normalizedOrder);
    const previousOrder = sourceOrder;
    const previousDisabled = disabledSources;
    setSourceOrder(normalizedOrder);
    setDisabledSources(normalizedDisabled);
    setBusy('order'); setError(''); setMessage('');
    try {
      const result = await api.setPlaybackSourceOrder({
        order: normalizedOrder,
        disabled: normalizedDisabled,
      });
      if (!result?.success) throw new Error(result?.error || '取源顺序保存失败');
      const savedOrder = normalizeOrder(result.order);
      setSourceOrder(savedOrder);
      setDisabledSources(normalizeDisabledList(result.disabled, savedOrder));
      if (result.availability) setSdkAvailable(result.availability.sdk !== false);
      setMessage(successMessage);
    } catch (failure) {
      setSourceOrder(previousOrder);
      setDisabledSources(previousDisabled);
      setError(failure.message || '取源顺序保存失败');
    } finally {
      orderSaving.current = false;
      setBusy('');
    }
  };

  const move = (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= sourceOrder.length || busy) return;
    const next = [...sourceOrder];
    [next[index], next[target]] = [next[target], next[index]];
    savePreferences(next, disabledSources, '取源优先级已保存，下次播放或下载立即使用。');
  };
  const isAvailable = id => id !== 'sdk' || sdkAvailable;
  const enabledCount = sourceOrder.filter(id => isAvailable(id) && !disabledSources.includes(id)).length;
  const firstEnabledId = sourceOrder.find(id => isAvailable(id) && !disabledSources.includes(id));
  const toggleDisabled = id => {
    if (busy) return;
    const isDisabled = disabledSources.includes(id);
    if (!isDisabled && isAvailable(id) && enabledCount <= 1) return;
    const nextDisabled = isDisabled
      ? disabledSources.filter(item => item !== id)
      : [...disabledSources, id];
    savePreferences(
      sourceOrder,
      nextDisabled,
      isDisabled ? '取源已重新启用，下次播放或下载立即使用。' : '取源已禁用，下次播放或下载将跳过该来源。',
    );
  };
  const testSource = async id => {
    if (!api?.testPlaybackSource || testStates[id]?.status === 'testing') return;
    setTestStates(prev => ({ ...prev, [id]: { status: 'testing' } }));
    try {
      const res = await api.testPlaybackSource(id);
      if (res?.success && res?.ok) {
        setTestStates(prev => ({
          ...prev,
          [id]: { status: 'ok', elapsedMs: res.elapsedMs || 0, quality: res.quality || '' },
        }));
      } else {
        setTestStates(prev => ({
          ...prev,
          [id]: { status: 'fail', elapsedMs: res?.elapsedMs || 0, error: res?.error || '取源不可用' },
        }));
      }
    } catch (failure) {
      setTestStates(prev => ({
        ...prev,
        [id]: { status: 'fail', error: failure?.message || '测试失败' },
      }));
    }
  };
  const isDefaultConfig = sourceOrder.every((id, index) => id === DEFAULT_SOURCE_ORDER[index])
    && disabledSources.length === DEFAULT_DISABLED_SOURCES.length
    && DEFAULT_DISABLED_SOURCES.every(id => disabledSources.includes(id));

  return <section className="settings-card source-pack-settings" aria-labelledby="source-pack-title">
    <div className="source-pack-top-head">
      <div className="source-pack-heading"><Shield size={18} /><h3 id="source-pack-title">{t("自动获取播放源")}</h3></div>
      {onOpenDiagnostics && (
        <button type="button" className="btn btn-outline btn-sm" onClick={onOpenDiagnostics}>
          <Sparkles size={14} />
          {t('AI 自检修复')}
        </button>
      )}
    </div>
    <label className="proxy-switch-row">
      <input type="checkbox" checked={status?.enabled !== false} disabled={!status || !!busy}
        onChange={event => run('toggle', () => api.setSourcePackEnabled(event.target.checked),
          next => next.enabled ? '自动获取播放源已开启。' : '自动获取播放源已关闭，现有策略保持不变。')} />
      <span className="proxy-switch-text">{t("自动检查签名取源更新")}
        <em>{t("启动时及每 6 小时检查一次。只接受经过安全校验的官方取源配置，不会执行远端脚本。")}</em>
      </span>
    </label>
    <div className="source-order-heading">
      <strong>{t("取源优先级")}</strong>
      <span>{t("可单独开关禁用或点击右侧箭头调整顺序；至少保留 1 个启用来源")}</span>
      {!isDefaultConfig && <button type="button" className="source-order-reset" disabled={!orderReady || !!busy}
        onClick={() => savePreferences(DEFAULT_SOURCE_ORDER, DEFAULT_DISABLED_SOURCES, '已恢复默认取源优先级。')}>{t("恢复默认")}</button>}
    </div>
    {firstEnabledId === 'web' && <p className="source-order-warning" role="status">
      {t("官网公开片源排在首位，可能优先得到较低画质的公开 MP4。")}
    </p>}
    <ol className="source-order-list" aria-label={t("取源优先级")}>
      {sourceOrder.map((id, index) => {
        const isDisabled = disabledSources.includes(id);
        const unavailable = !isAvailable(id);
        const isLastEnabled = !isDisabled && !unavailable && enabledCount <= 1;
        const label = t(sourceDetails[id]?.[0] || id);
        const probe = testStates[id];
        const isTesting = probe?.status === 'testing';
        const probeTitle = probe?.status === 'ok'
          ? `${t('可获取视频')}${probe.quality ? ` · ${probe.quality}` : ''}${probe.elapsedMs ? ` · ${probe.elapsedMs}ms` : ''}（${t('点击重测')}）`
          : probe?.status === 'fail'
            ? `${t(probe.error || '暂不可用')}（${t('点击重测')}）`
            : t('测试该取源能否获取视频');
        return <li key={id} className={isDisabled ? 'is-disabled' : ''}>
          <span className="source-order-index">{index + 1}</span>
          <span className="source-order-copy">
            <strong>{label}</strong>
            <small>{unavailable ? t('当前环境未内置或未启用 SDK；置顶会先失败一次再继续回退') : t(sourceDetails[id]?.[1] || '')}</small>
            {probe?.status === 'fail' && probe.error && (
              <small className="source-order-probe-error" role="status">{t(probe.error)}</small>
            )}
            {unavailable && <span className="source-order-unavailable">{t('当前不可用')}</span>}
          </span>
          {isDisabled && <span className="source-order-disabled-tag">{t("已禁用")}</span>}
          <span className="source-order-actions">
            <button
              type="button"
              className={`source-order-test${probe?.status === 'ok' ? ' is-ok' : probe?.status === 'fail' ? ' is-fail' : ''}`}
              disabled={isTesting || unavailable || !api?.testPlaybackSource}
              title={probeTitle}
              aria-label={`${t('测试')} ${label}`}
              onClick={() => testSource(id)}
            >
              {probe?.status === 'ok' && <span className="source-order-dot ok" aria-hidden="true" />}
              {probe?.status === 'fail' && <span className="source-order-dot fail" aria-hidden="true" />}
              <span>{t(isTesting ? '测试中…' : probe?.status === 'ok' ? '可用' : probe?.status === 'fail' ? '失败' : '测试')}</span>
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={!isDisabled}
              aria-label={isLastEnabled ? `${t('至少保留 1 个启用来源')} ${label}` : `${isDisabled ? t('启用') : t('禁用')} ${label}`}
              title={isLastEnabled ? t('至少保留 1 个启用来源') : (isDisabled ? t('点击启用该取源') : t('点击禁用该取源'))}
              className={`source-order-toggle${isDisabled ? '' : ' is-enabled'}${isLastEnabled ? ' is-locked' : ''}`}
              disabled={isLastEnabled || !orderReady || !!busy}
              onClick={() => toggleDisabled(id)}
            >
              <span className="source-order-toggle-thumb" aria-hidden="true" />
            </button>
            <button type="button" className="source-order-arrow up" aria-label={`${t('上移')} ${label}`}
              disabled={index === 0 || !orderReady || !!busy} onClick={() => move(index, -1)}><ChevronDown size={16} /></button>
            <button type="button" className="source-order-arrow" aria-label={`${t('下移')} ${label}`}
              disabled={index === sourceOrder.length - 1 || !orderReady || !!busy} onClick={() => move(index, 1)}><ChevronDown size={16} /></button>
          </span>
        </li>;
      })}
    </ol>

    {override && (
      <div className="strategy-override-banner" role="status">
        <div>
          <strong>{t('当前正在使用临时取源方案')}</strong>
          <span>
            {t('来源：{0}', [t(overrideSourceName)])}
            {override.label ? ` · ${t(override.label)}` : ''}
            {override.shortFingerprint ? ` · #${override.shortFingerprint}` : ''}
          </span>
        </div>
        <button type="button" className="btn btn-outline btn-sm" disabled={!!busy} onClick={restoreOfficialPack}>
          {t(busy === 'restore-official' ? '正在还原…' : '还原官方方案')}
        </button>
      </div>
    )}

    {customStrategies.length > 0 && (
      <div className="custom-strategy-section">
        <div className="source-order-heading" style={{ marginTop: 14 }}>
          <strong>{t('我的自定义方案')}</strong>
          <span>{t('已保存 {0} 条，可随时试播启用、编辑或分享给社区', [customStrategies.length])}</span>
          {api?.strategySaveCustom && (
            <button type="button" className="source-order-reset" disabled={!!busy} onClick={() => openCustomEditor(null)}>
              + {t('新建方案')}
            </button>
          )}
        </div>
        <ul className="custom-strategy-list" aria-label={t('我的自定义方案')}>
          {customStrategies.map((item) => {
            const isActive = Boolean(override) && status?.effectiveFingerprint === item.fingerprint;
            return (
              <li key={item.id} className={isActive ? 'is-active' : ''}>
                <div className="custom-strategy-copy">
                  <div className="custom-strategy-title">
                    <strong>{t(item.name)}</strong>
                    {isActive && <span className="ai-agent-selected-tag">{t('当前生效')}</span>}
                    {item.verifiedAt > 0 && <span className="custom-strategy-verified-tag">{t('已试播')}</span>}
                  </div>
                  <small>
                    {item.summary ? `${item.summary} · ` : ''}
                    {t('{0} 条线路', [item.routeCount || item.policy?.routes?.length || 0])}
                    {` · #${item.shortFingerprint}`}
                  </small>
                </div>
                <div className="custom-strategy-actions">
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={isActive || !!busy}
                    onClick={() => applyVerifiedStrategy({
                      policy: item.policy,
                      source: 'manual',
                      label: item.name,
                      saveAsCustom: true,
                      customId: item.id,
                      summary: item.summary,
                    })}
                  >
                    {t(isActive ? '生效中' : '试播并启用')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    disabled={!!busy}
                    onClick={() => openCustomEditor(item)}
                  >
                    {t('编辑')}
                  </button>
                  {api?.strategyUpload && (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={!!busy}
                      onClick={() => openUploadModal(`custom:${item.id}`)}
                    >
                      {t('分享')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    aria-label={`${t('删除')} ${item.name}`}
                    disabled={!!busy}
                    onClick={() => deleteCustomStrategy(item)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    )}

    <div className="source-pack-meta-head">
      <div className="source-pack-meta-copy">
        <strong>{t('官方策略包状态')}</strong>
        <small>{t('自动同步并核验官方取源配置，支持手动检查更新或回退上一版')}</small>
      </div>
      <div className="source-pack-meta-btns">
        <button type="button" className="btn btn-outline btn-sm" disabled={!status || !!busy || status.enabled === false}
          onClick={() => run('check', () => api.checkSourcePack(),
            next => next.updated ? ['已更新到策略第 {0} 版。', [next.revision]] : next.upToDate ? '当前已经是最新取源策略。' : '已读取取源策略。')}>
          <RefreshCw size={14} className={busy === 'check' ? 'spin' : undefined} />{t(busy === 'check' ? '正在检查…' : '立即检查')}
        </button>
        <button type="button" className="btn btn-outline btn-sm" disabled={!status?.canRollback || !!busy}
          onClick={() => run('rollback', () => api.rollbackSourcePack(),
            next => ['已回滚到策略第 {0} 版。', [next.revision]])}>
          {t(busy === 'rollback' ? '正在回滚…' : '回滚上一版')}
        </button>
      </div>
    </div>

    <div className="source-pack-status" role="status">
      <div><span>{t("当前策略")}</span><strong>{sourceLabel}</strong></div>
      <div><span>{t("策略版本")}</span><strong>{status?.revision || 0}</strong></div>
      <div><span>{t("发布时间")}</span><strong>{status?.issuedAt ? new Date(status.issuedAt).toLocaleString() : t('内置默认')}</strong></div>
      <div><span>{t("最近检查")}</span><strong>{status?.lastCheckAt ? new Date(status.lastCheckAt).toLocaleString() : t('尚未检查')}</strong></div>
    </div>

    {(api?.strategySaveCustom || api?.strategyParseImport || api?.strategyUpload) && (
      <div className="source-hub-tools-section">
        <div className="diag-tools-head" style={{ marginBottom: 10 }}>
          <div className="diag-tools-head-copy">
            <strong>{t('自定义方案与社区共享')}</strong>
            <small>{t('支持自定义编写、借助外部 AI 生成、从链接或文件导入，并可验证后分享给他人')}</small>
          </div>
        </div>
        <div className="diag-tools-grid">
          {api?.strategySaveCustom && (
            <button type="button" className="diag-tool-card" disabled={!!busy} onClick={() => openCustomEditor(null)}>
              <span className="diag-tool-copy">
                <strong className="source-hub-card-title"><Edit3 size={14} />{t('自定义策略')}</strong>
                <small>{t('手动编辑取源方案，或一键复制提示词给外部 AI 生成')}</small>
              </span>
              <span className="diag-tool-action">{t('创作')}</span>
            </button>
          )}
          {api?.strategyParseImport && (
            <button type="button" className="diag-tool-card" disabled={!!busy} onClick={openImportModal}>
              <span className="diag-tool-copy">
                <strong className="source-hub-card-title"><Download size={14} />{t('导入策略')}</strong>
                <small>{t('粘贴方案文本、社区导入链接或选择本地文件试播启用')}</small>
              </span>
              <span className="diag-tool-action">{t('导入')}</span>
            </button>
          )}
          {api?.strategyUpload && (
            <button type="button" className="diag-tool-card" disabled={!!busy} onClick={() => openUploadModal()}>
              <span className="diag-tool-copy">
                <strong className="source-hub-card-title"><Upload size={14} />{t('分享策略')}</strong>
                <small>{t('试播验证通过后，去隐私分享到社区策略中心')}</small>
              </span>
              <span className="diag-tool-action">{t('分享')}</span>
            </button>
          )}
          <button type="button" className="diag-tool-card" disabled={!!busy} onClick={openOfficialHub}>
            <span className="diag-tool-copy">
              <strong className="source-hub-card-title"><ExternalLink size={14} />{t('社区策略中心')}</strong>
              <small>{t('前往 {0} 浏览最新社区方案与一键导入链接', [hubUrl.replace(/^https?:\/\/|\/+$/g, '')])}</small>
            </span>
            <span className="diag-tool-action">{t('前往')}</span>
          </button>
        </div>
      </div>
    )}

    {message && <p className="source-pack-message" role="status">{Array.isArray(message) ? t(message[0], message[1]) : t(message)}</p>}
    {error && <p className="alert alert-error" role="alert">{t(error)}</p>}

    {customOpen && (
      <div className="proxy-modal-mask" onClick={closeCustomEditor}>
        <div className="proxy-modal strategy-modal is-wide" role="dialog" aria-modal="true" aria-labelledby="strategy-custom-title" onClick={e => e.stopPropagation()}>
          <div className="proxy-modal-head">
            <div className="proxy-modal-title" id="strategy-custom-title">
              <Edit3 size={16} />
              <span>{t(customEditId ? '编辑自定义策略' : '自定义取源策略')}</span>
            </div>
            <button type="button" className="btn btn-outline btn-sm" aria-label={t('关闭')} onClick={closeCustomEditor}>
              <X size={14} />
            </button>
          </div>
          <div className="proxy-modal-body">
            {api?.strategyBuildExternalPrompt && (
              <div className="strategy-external-ai-box">
                <div className="strategy-external-ai-copy">
                  <strong>
                    <Sparkles size={14} />
                    {t('让外部 AI（ChatGPT / Claude / Gemini / Cursor）帮忙生成')}
                  </strong>
                  <span>{t('一键复制带格式要求和当前去隐私配置的提示词，发送给任意 AI 后把结果粘回下方即可试播验证。')}</span>
                </div>
                <div className="strategy-external-ai-controls">
                  <label className="strategy-inline-check">
                    <input
                      type="checkbox"
                      checked={promptWithProbes}
                      disabled={customBusy === 'prompt'}
                      onChange={(e) => setPromptWithProbes(e.target.checked)}
                    />
                    <span>{t('附带实时线路检测（更准确，约 3–5 秒）')}</span>
                  </label>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!!customBusy}
                    onClick={copyPromptForExternalAi}
                  >
                    <Copy size={13} />
                    {t(customBusy === 'prompt' ? '正在生成…' : '复制给外部 AI 的提示词')}
                  </button>
                </div>
              </div>
            )}

            <details className="strategy-spec-box">
              <summary>{t('查看高级格式说明（选填，供手动编写参考）')}</summary>
              <div className="strategy-spec-content">
                <p>
                  {t('支持标准 JSON 策略配置（需包含 routes 列表；直接粘贴外部 AI 返回的代码块也会自动识别）：')}
                </p>
                <ul className="strategy-spec-list">
                  <li><code>id</code>：{t('线路标识，支持内置线路或自定义线路名称')}</li>
                  <li><code>order</code>：{t('尝试顺序（0–1000，数字越小越先尝试）')}；<code>enabled</code>：{t('是否启用（默认开启）')}</li>
                  <li><code>auth</code>：{t('签名模式（v5 / player / none）')}；<code>field21</code>：{t('可选数字参数')}</li>
                  <li><code>url</code>：{t('可选请求地址，仅允许安全白名单域名且不含查询参数')}</li>
                  <li><code>values</code> / <code>body</code> / <code>headers</code>：{t('可选扩展参数，系统会自动拦截敏感与身份字段')}</li>
                </ul>
              </div>
            </details>

            <div className="ai-field-grid">
              <label className="ai-field">
                <span>{t('方案名称')}</span>
                <input
                  type="text"
                  className="input-field"
                  maxLength={60}
                  value={customName}
                  placeholder={t('例如：1080P 优先播放方案')}
                  onChange={(e) => setCustomName(e.target.value)}
                />
              </label>
              <label className="ai-field">
                <span>{t('简要说明（可选）')}</span>
                <input
                  type="text"
                  className="input-field"
                  maxLength={120}
                  value={customSummary}
                  placeholder={t('例如：调整线路顺序，解决清晰度异常')}
                  onChange={(e) => setCustomSummary(e.target.value)}
                />
              </label>
            </div>

            <div className="ai-field">
              <div className="strategy-editor-toolbar">
                <span>{t('方案配置内容')}</span>
                <div className="strategy-editor-quick">
                  <button type="button" className="source-order-test" onClick={() => loadJsonIntoCustomEditor('active')}>
                    {t('载入当前方案')}
                  </button>
                  <button type="button" className="source-order-test" onClick={() => loadJsonIntoCustomEditor('official')}>
                    {t('载入官方包')}
                  </button>
                  <button type="button" className="source-order-test" onClick={() => loadJsonIntoCustomEditor('template')}>
                    {t('填入示例')}
                  </button>
                  <button type="button" className="source-order-test" onClick={() => loadJsonIntoCustomEditor('format')}>
                    {t('整理格式')}
                  </button>
                </div>
              </div>
              <textarea
                className="input-field strategy-textarea"
                rows={9}
                spellCheck={false}
                value={customJson}
                placeholder={t('在此粘贴策略内容…')}
                onChange={(e) => {
                  setCustomJson(e.target.value);
                  setCustomPreview(null);
                  setCustomError('');
                }}
              />
            </div>

            {customPreview && (
              <div className="strategy-candidate-box">
                <div className="strategy-fp-row">
                  <span>{t('安全校验通过（共 {0} 条线路）', [customPreview.policy?.routes?.length || 0])}</span>
                  <code>#{customPreview.shortFingerprint}</code>
                </div>
                <StrategyDiffList diff={customPreview.diff} />
                {customPreview.sandboxVerified ? (
                  <div className="proxy-test-result ok" role="status">
                    <Check size={14} />
                    <span>
                      {t('试播验证通过：已连上 {0}{1}', [
                        customPreview.playback?.matchedRoute || 'app',
                        customPreview.playback?.quality ? ` · ${customPreview.playback.quality}` : '',
                      ])}
                    </span>
                  </div>
                ) : (
                  <div className="proxy-test-result warn" role="status">
                    <AlertCircle size={14} />
                    <span>{customPreview.sandboxError ? t('试播验证未通过：{0}', [customPreview.sandboxError]) : t('请点击「试播验证」，确认可播放后即可启用。')}</span>
                  </div>
                )}
              </div>
            )}

            <div className="source-pack-actions">
              <button type="button" className="btn btn-outline btn-sm" disabled={!!customBusy || !customJson.trim()} onClick={validateCustomJson}>
                {t(customBusy === 'parse' ? '校验中…' : '校验并预览差异')}
              </button>
              <button type="button" className="btn btn-outline btn-sm" disabled={!!customBusy || !!busy || !customJson.trim()} onClick={testCustomInSandbox}>
                {t(customBusy === 'sandbox' ? '试播验证中…' : '试播验证')}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!customPreview?.sandboxVerified || !!customBusy || !!busy}
                onClick={saveAndApplyCustom}
              >
                {t(busy === 'apply-override' ? '正在应用…' : '保存并启用')}
              </button>
              <button type="button" className="btn btn-outline btn-sm" disabled={!!customBusy || !customJson.trim()} onClick={saveCustomOnly}>
                {t(customBusy === 'save' ? '保存中…' : '仅保存到方案库')}
              </button>
            </div>

            {customNotice && <p className="source-pack-message" role="status" style={{ marginTop: 0 }}>{t(customNotice)}</p>}
            {customError && <p className="alert alert-error" role="alert">{t(customError)}</p>}
          </div>
        </div>
      </div>
    )}

    {importOpen && (
      <div className="proxy-modal-mask" onClick={closeImportModal}>
        <div className="proxy-modal strategy-modal" role="dialog" aria-modal="true" aria-labelledby="strategy-import-title" onClick={e => e.stopPropagation()}>
          <div className="proxy-modal-head">
            <div className="proxy-modal-title" id="strategy-import-title">
              <Download size={16} />
              <span>{t('导入取源策略')}</span>
            </div>
            <button type="button" className="btn btn-outline btn-sm" aria-label={t('关闭')} onClick={closeImportModal}>
              <X size={14} />
            </button>
          </div>
          <div className="proxy-modal-body">
            <div className="strategy-hub-link-bar">
              <span>{t('可前往社区策略中心浏览他人分享的方案与一键导入链接：')}</span>
              <button type="button" className="btn btn-outline btn-sm" onClick={openOfficialHub}>
                <ExternalLink size={13} />
                {t('前往社区 ({0})', [hubUrl.replace(/^https?:\/\/|\/+$/g, '')])}
              </button>
            </div>

            {!importDraft && (
              <>
                <p className="settings-hint">
                  {t('粘贴社区方案、AI 生成内容或一键导入链接，或选择本地策略文件；需通过安全校验与试播验证后才能启用。')}
                </p>
                <textarea
                  className="input-field strategy-textarea"
                  rows={5}
                  value={importInput}
                  placeholder={t('粘贴策略内容或 hongguo-drama://import-strategy?... 链接')}
                  onChange={(e) => setImportInput(e.target.value)}
                />
                <div className="source-pack-actions">
                  <button type="button" className="btn btn-primary btn-sm" disabled={!!importBusy || !importInput.trim()} onClick={parseImportText}>
                    {t(importBusy === 'parse' ? '解析中…' : '解析并预览差异')}
                  </button>
                  <button type="button" className="btn btn-outline btn-sm" disabled={!!importBusy} onClick={pickImportFile}>
                    {t('选择本地文件')}
                  </button>
                </div>
              </>
            )}

            {importDraft && (
              <div className="strategy-candidate-box">
                <div className="strategy-fp-row">
                  <strong>{importDraft.label || t('待导入取源方案')}</strong>
                  <code>#{importDraft.shortFingerprint}</code>
                </div>
                {importDraft.diagnosis && <p className="strategy-ai-diagnosis">{importDraft.diagnosis}</p>}
                {importDraft.duplicate?.duplicate && (
                  <div className="proxy-test-result warn" role="status">
                    <AlertCircle size={14} />
                    <span>{t('该方案与「{0}」内容完全一致。', [t(importDraft.duplicate.label || '官方策略包')])}</span>
                  </div>
                )}
                <StrategyDiffList diff={importDraft.diff} />
                {importDraft.sandboxVerified ? (
                  <div className="proxy-test-result ok" role="status">
                    <Check size={14} />
                    <span>
                      {t('试播验证通过：已连上 {0}{1}', [
                        importDraft.playback?.matchedRoute || 'app',
                        importDraft.playback?.quality ? ` · ${importDraft.playback.quality}` : '',
                      ])}
                    </span>
                  </div>
                ) : (
                  <div className="proxy-test-result warn" role="status">
                    <AlertCircle size={14} />
                    <span>{importDraft.sandboxError ? t('试播验证未通过：{0}', [importDraft.sandboxError]) : t('请先执行试播验证，通过后即可启用。')}</span>
                  </div>
                )}
                {api?.strategySaveCustom && (
                  <label className="strategy-inline-check" style={{ marginTop: 2 }}>
                    <input
                      type="checkbox"
                      checked={importSaveToLibrary}
                      onChange={(e) => setImportSaveToLibrary(e.target.checked)}
                    />
                    <span>{t('启用时同时保存到「我的自定义方案」，方便日后切换')}</span>
                  </label>
                )}
                <div className="source-pack-actions" style={{ marginTop: 8 }}>
                  <button type="button" className="btn btn-outline btn-sm" disabled={!!importBusy || !!busy} onClick={testImportDraftInSandbox}>
                    {t(importBusy === 'sandbox' ? '试播验证中…' : '试播验证')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={!importDraft.sandboxVerified || !!importBusy || !!busy}
                    onClick={() => applyVerifiedStrategy({
                      policy: importDraft.policy,
                      source: importDraft.source || 'community-import',
                      label: importDraft.label || '社区导入方案',
                      saveAsCustom: importSaveToLibrary,
                      summary: importDraft.summary || '',
                    }, { onDone: closeImportModal, onError: setImportError })}
                  >
                    {t(busy === 'apply-override' ? '正在应用…' : '确认启用方案')}
                  </button>
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => setImportDraft(null)}>
                    {t('重新输入')}
                  </button>
                </div>
              </div>
            )}

            {importError && <p className="alert alert-error" role="alert">{t(importError)}</p>}
          </div>
        </div>
      </div>
    )}

    {uploadOpen && (() => {
      const selectedTarget = resolveUploadTarget(uploadTargetKey);
      const activeOptionLabel = override
        ? t('当前生效方案：{0}（{1}）', [t(override.label || overrideSourceName), t(overrideSourceName)])
        : t('当前生效方案：{0}（官方原包）', [t(workspace?.active?.label || '官方策略包')]);
      return (
        <div className="proxy-modal-mask" onClick={() => setUploadOpen(false)}>
          <div className="proxy-modal strategy-modal" role="dialog" aria-modal="true" aria-labelledby="strategy-upload-title" onClick={e => e.stopPropagation()}>
            <div className="proxy-modal-head">
              <div className="proxy-modal-title" id="strategy-upload-title">
                <Upload size={16} />
                <span>{t('分享方案到社区策略中心')}</span>
              </div>
              <button type="button" className="btn btn-outline btn-sm" aria-label={t('关闭')} onClick={() => setUploadOpen(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="proxy-modal-body">
              <div className="strategy-hub-link-bar">
                <span>{t('分享前会自动清除账号、登录态、代理密码与设备信息，只上传纯线路配置供他人参考。')}</span>
                <button type="button" className="btn btn-outline btn-sm" onClick={openOfficialHub}>
                  <ExternalLink size={13} />
                  {t('打开社区')}
                </button>
              </div>

              <div className="ai-field">
                <span>{t('选择要分享的方案')}</span>
                <div className="strategy-upload-picker-row">
                  <select
                    className="input-field"
                    value={uploadTargetKey}
                    disabled={uploadBusy === 'upload'}
                    onChange={(e) => selectUploadTarget(e.target.value)}
                  >
                    <option value="active">{activeOptionLabel}</option>
                    {customStrategies.map(item => (
                      <option key={item.id} value={`custom:${item.id}`}>
                        {t('自定义方案：{0}（{1} 条线路 · #{2}）', [item.name, item.routeCount || item.policy?.routes?.length || 0, item.shortFingerprint])}
                      </option>
                    ))}
                    <option value="file">
                      {uploadFileDraft
                        ? t('本地文件：{0}（#{1}）', [uploadFileDraft.label || t('已选文件'), uploadFileDraft.shortFingerprint])
                        : t('从本地选择策略文件…')}
                    </option>
                  </select>
                  {api?.strategyPickImportFile && (
                    <button type="button" className="btn btn-outline btn-sm" disabled={!!uploadBusy} onClick={pickUploadFile}>
                      {t('选择文件')}
                    </button>
                  )}
                </div>
              </div>

              {uploadTargetKey === 'file' && !selectedTarget ? (
                <p className="settings-hint">{t('请点击右侧「选择文件」挑选一个本地策略文件。')}</p>
              ) : (
                <>
                  {selectedTarget && (
                    <div className="strategy-candidate-box">
                      <div className="strategy-fp-row">
                        <div className="strategy-upload-preview-head">
                          <strong>{t(selectedTarget.name)}</strong>
                          <span className="strategy-engine-chip">{t(selectedTarget.sourceBadge)}</span>
                        </div>
                        {(uploadState?.shortFingerprint || selectedTarget.shortFingerprint) && (
                          <code>#{uploadState?.shortFingerprint || selectedTarget.shortFingerprint}</code>
                        )}
                      </div>
                      <span className="settings-hint">
                        {t('相对官方策略包的改动（共 {0} 条线路）：', [uploadState?.routeCount || selectedTarget.routeCount || 0])}
                      </span>
                      {uploadState?.diff
                        ? <StrategyDiffList diff={uploadState.diff} />
                        : uploadBusy === 'check'
                          ? <p className="settings-hint">{t('正在对比差异并检查是否重复…')}</p>
                          : null}
                    </div>
                  )}

                  {uploadState?.duplicate ? (
                    <div className="proxy-test-result warn" role="status">
                      <AlertCircle size={14} />
                      <span>
                        {uploadState.source === 'official'
                          ? t('所选方案与「{0}」完全一致，无需重复分享。可在上方改选自定义方案或本地文件。', [t(uploadState.label || '官方策略包')])
                          : t('社区已有相同方案：{0}，无需重复分享。', [t(uploadState.existing?.label || uploadState.label || '官方或社区方案')])}
                      </span>
                    </div>
                  ) : uploadState?.uploaded ? (
                    <div className="proxy-test-result ok" role="status">
                      <Check size={14} />
                      <span>{t(uploadState.message || '已分享到社区策略中心')}</span>
                    </div>
                  ) : (
                    <>
                      {uploadState?.remoteError && (
                        <p className="settings-hint">{t('查重提示：{0}', [uploadState.remoteError])}</p>
                      )}
                      <label className="ai-field">
                        <span>{t('方案名称')}</span>
                        <input
                          type="text"
                          className="input-field"
                          maxLength={60}
                          value={uploadLabel}
                          placeholder={t('例如：1080P 优先播放方案')}
                          onChange={(e) => setUploadLabel(e.target.value)}
                        />
                      </label>
                      <label className="ai-field">
                        <span>{t('修复说明（可选，请勿填写个人隐私）')}</span>
                        <input
                          type="text"
                          className="input-field"
                          maxLength={120}
                          value={uploadSummary}
                          placeholder={t('例如：调整优先线路，解决无法加载画面问题')}
                          onChange={(e) => setUploadSummary(e.target.value)}
                        />
                      </label>
                      <div className="source-pack-actions">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={!!uploadBusy || uploadState?.duplicate === true || !selectedTarget || (uploadTargetKey === 'file' && !selectedTarget.policy)}
                          onClick={runStrategyUpload}
                        >
                          {t(uploadBusy === 'upload' ? '验证并分享中…' : '试播验证并分享')}
                        </button>
                        {(uploadState?.fallbackJson || uploadState?.sanitizedJson) && (
                          <button
                            type="button"
                            className="btn btn-outline btn-sm"
                            onClick={() => copySanitizedJson(uploadState.fallbackJson || uploadState.sanitizedJson)}
                          >
                            <Copy size={13} />
                            {t('复制去隐私策略')}
                          </button>
                        )}
                      </div>
                    </>
                  )}
                  {uploadState?.error && !uploadState?.duplicate && (
                    <p className="alert alert-error" role="alert">{t(uploadState.error)}</p>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      );
    })()}
  </section>;
}
