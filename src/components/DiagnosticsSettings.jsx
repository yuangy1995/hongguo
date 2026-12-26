import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t, useLanguage } from '../i18n';
import { SOFT_BACKENDS, normalizeSoftBackend, writeHevcWebCodecsCache } from '../softwareVideo.mjs';
import { RefreshCw, Check, AlertCircle, Activity, Sparkles, Settings, Shield } from './icons';
import { StrategyDiffList } from './SourcePackSettings';
import AiEngineSettings from './AiEngineSettings';
import { useSoftCheckboxDrag } from './SoftControls';
import './Settings.css';

const BACKEND_LABELS = {
  auto: '自动（WebCodecs 优先，异常回退 WASM）',
  webcodecs: '强制 WebCodecs',
  wasm: '仅 WASM 软解',
};

const DIAGNOSE_STAGES = [
  { id: 'collect', label: '检查本地环境与播放线路' },
  { id: 'invoke', label: 'AI 智能分析并尝试修复方案' },
  { id: 'parse', label: '核对方案安全性与格式' },
  { id: 'sandbox', label: '安全试播验证可用性' },
];

const AGENT_ACTION_LABELS = {
  probe_upstream: '检测线路',
  test_policy: '试播验证',
  rotate_device: '切换设备',
  finish: '生成方案',
  parse_error: '自动修正',
  finish_rejected: '安全修正',
};

function createInitialSteps() {
  return DIAGNOSE_STAGES.map(stage => ({
    id: stage.id,
    label: stage.label,
    status: 'pending',
    detail: '',
  }));
}

export default function DiagnosticsSettings({ standalone = true, onOpenStrategyCenter = null } = {}) {
  useLanguage();
  const api = window.electronAPI;
  const pageRef = useRef(null);
  useSoftCheckboxDrag(pageRef);
  const [softBackend, setSoftBackend] = useState(() => {
    try { return normalizeSoftBackend(localStorage.getItem('hongguo.softBackend')); }
    catch { return 'auto'; }
  });
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState(null);
  const [notice, setNotice] = useState('');

  const [aiEngineState, setAiEngineState] = useState({
    config: null,
    activeSummary: null,
    isReady: null,
    readyAgentNames: [],
    detecting: false,
  });
  const [aiDiagnoseBusy, setAiDiagnoseBusy] = useState(false);
  const [aiApplyBusy, setAiApplyBusy] = useState(false);
  const [aiProgress, setAiProgress] = useState(null);
  const [aiElapsedSec, setAiElapsedSec] = useState(0);
  const [aiResult, setAiResult] = useState(null);
  const [aiNotice, setAiNotice] = useState('');
  const [aiError, setAiError] = useState('');

  const handleEngineStateChange = useCallback((next) => {
    if (!next) return;
    setAiEngineState(prev => ({
      config: next.config ?? prev.config,
      activeSummary: next.activeSummary ?? prev.activeSummary,
      isReady: next.isReady !== undefined ? next.isReady : prev.isReady,
      readyAgentNames: Array.isArray(next.readyAgentNames) ? next.readyAgentNames : prev.readyAgentNames,
      detecting: Boolean(next.detecting),
    }));
  }, []);

  useEffect(() => {
    if (!standalone) return undefined;
    let active = true;
    const offProgress = api?.onAiDiagnoseProgress?.((progress) => {
      if (!active || !progress) return;
      if (progress.engine) {
        setAiEngineState(prev => ({ ...prev, activeSummary: progress.engine }));
      }
      setAiProgress(prev => {
        const steps = (prev?.steps || createInitialSteps()).map(step => (
          step.id === progress.stage
            ? { ...step, status: progress.status || 'running', detail: progress.detail || step.detail }
            : step
        ));
        return {
          engine: progress.engine || prev?.engine || null,
          currentStage: progress.stage,
          currentDetail: progress.detail || prev?.currentDetail || '',
          routeProbes: progress.routeProbes || prev?.routeProbes || [],
          agentTrace: Array.isArray(progress.agentTrace) ? progress.agentTrace : (prev?.agentTrace || []),
          steps,
        };
      });
    });
    return () => { active = false; offProgress?.(); };
  }, [standalone]);

  useEffect(() => {
    if (!aiDiagnoseBusy) return undefined;
    setAiElapsedSec(0);
    const started = Date.now();
    const timer = setInterval(() => {
      setAiElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [aiDiagnoseBusy]);

  const scrollToAiEngine = () => {
    document.getElementById('ai-engine-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const runAiHeal = async () => {
    if (!api?.aiDiagnoseStrategy || aiDiagnoseBusy || aiApplyBusy) return;
    setAiDiagnoseBusy(true);
    setAiError('');
    setAiNotice('');
    setAiResult(null);
    setAiProgress({
      engine: aiEngineState.activeSummary,
      currentStage: 'collect',
      currentDetail: '正在检查本地环境与播放线路状态…',
      routeProbes: [],
      steps: createInitialSteps().map((step, idx) => (
        idx === 0 ? { ...step, status: 'running', detail: '正在检查本地环境与播放线路状态…' } : step
      )),
    });
    try {
      const res = await api.aiDiagnoseStrategy(aiEngineState.config ? { engineConfig: aiEngineState.config } : {});
      if (res?.cancelled) {
        setAiNotice('已取消本次 AI 自检。');
        setAiProgress(null);
        return;
      }
      if (!res?.success) throw new Error(res?.error || 'AI 自检诊断失败');
      if (res.engine) {
        setAiEngineState(prev => ({ ...prev, activeSummary: res.engine }));
      }
      setAiResult(res);
    } catch (err) {
      setAiError(err?.message || 'AI 自检诊断失败，请先确认已选引擎可用。');
    } finally {
      setAiDiagnoseBusy(false);
    }
  };

  const cancelAiHeal = async () => {
    try { await api?.aiCancelDiagnose?.(); } catch {}
  };

  const applyAiStrategy = async () => {
    if (!api?.strategyApplyOverride || !aiResult?.candidatePolicy || aiApplyBusy) return;
    setAiApplyBusy(true);
    setAiError('');
    setAiNotice('');
    try {
      const pb = aiResult.sandbox?.playback;
      const cleanLabel = pb?.matchedRoute
        ? `${pb.matchedRoute}${pb.quality ? ` · ${pb.quality}` : ''}`
        : 'AI 自检修复方案';
      const res = await api.strategyApplyOverride({
        policy: aiResult.candidatePolicy,
        source: 'ai-heal',
        label: cleanLabel,
      });
      if (!res?.success) throw new Error(res?.error || '应用临时取源方案失败');
      setAiNotice('已应用临时取源方案，可在「设置 → 来源与网络」中查看或随时一键还原官方方案。');
      setAiResult(null);
    } catch (err) {
      setAiError(err?.message || '应用临时取源方案失败');
    } finally {
      setAiApplyBusy(false);
    }
  };

  const handleBackendChange = (value) => {
    const next = normalizeSoftBackend(value);
    try {
      localStorage.setItem('hongguo.softBackend', next);
      setSoftBackend(next);
      setNotice(t('软解后端已切换为：{0}', [t(BACKEND_LABELS[next])]));
    } catch {
      setNotice('设置保存失败，请重试');
    }
  };

  const runDiagnose = async ({ preserveNotice = false } = {}) => {
    if (busy || !api?.diagnoseLocalPlay) return;
    if (!preserveNotice) {
      setNotice('');
      setReport(null);
    }
    setBusy(true);
    try {
      const res = await api.diagnoseLocalPlay();
      if (res?.success) setReport(res);
      else setNotice(res?.error || '诊断失败');
    } catch (error) {
      setNotice(error?.message || '诊断失败');
    } finally {
      setBusy(false);
    }
  };

  const runFixLoopbackProxy = async () => {
    if (busy || !api?.fixLoopbackProxy) return;
    setNotice('');
    setBusy(true);
    try {
      const res = await api.fixLoopbackProxy();
      if (!res?.success) {
        setNotice(res?.error || '修复失败，请检查代理设置');
        return;
      }
      const summary = Array.isArray(res.actions) && res.actions.length
        ? res.actions.map(action => t(action)).join(t('；'))
        : t('已尝试修复回环代理');
      if (api?.diagnoseLocalPlay) {
        const refreshed = await api.diagnoseLocalPlay();
        if (refreshed?.success) setReport(refreshed);
      }
      setNotice(summary);
    } catch (error) {
      setNotice(error?.message || '修复失败，请检查代理设置');
    } finally {
      setBusy(false);
    }
  };

  const runFirewall = async () => {
    if (!api?.openFirewallSettings) return;
    try {
      const result = await api.openFirewallSettings();
      setNotice(result?.message || result?.error || '');
    } catch (error) {
      setNotice(error?.message || '诊断失败');
    }
  };

  const runResetHevc = async () => {
    writeHevcWebCodecsCache(null);
    try { await api?.setHevcCache?.(null); } catch {}
    setNotice('已重置 HEVC/WebCodecs 探测缓存，下次软解播放将重新探测');
    if (report) await runDiagnose({ preserveNotice: true });
  };

  const runRelink = async () => {
    if (busy || !api?.relinkDownloads) return;
    setBusy(true);
    try {
      const res = await api.relinkDownloads();
      if (res?.success) {
        setNotice(t('扫描 {0} 个本地视频：正常 {1}，重连 {2}，缺失 {3}', [res.scannedFiles, res.intact, res.relinked, res.missing]));
      } else {
        setNotice(res?.error || '扫描重连失败');
      }
    } catch (error) {
      setNotice(error?.message || '扫描重连失败');
    } finally {
      setBusy(false);
    }
  };

  const runRotateFingerprint = async () => {
    if (busy || !api?.rotateDeviceFingerprint) return;
    setBusy(true);
    try {
      const res = await api.rotateDeviceFingerprint();
      if (res?.success) {
        const label = res.profile?.label || [res.profile?.brand, res.profile?.model].filter(Boolean).join(' ') || t('新设备');
        setNotice(t('已切换设备指纹为：{0}，并清空受限缓存，可直接重试播放或下载', [label]));
      } else {
        setNotice(res?.error || '切换设备指纹失败');
      }
    } catch (error) {
      setNotice(error?.message || '切换设备指纹失败');
    } finally {
      setBusy(false);
    }
  };

  const activeSummary = aiEngineState.activeSummary;
  const aiReady = aiEngineState.isReady;

  const aiTopSection = standalone && api?.aiDiagnoseStrategy ? (
    <div className="ai-top-heal-wrap">
      <div className={`ai-active-banner${aiReady === false ? ' is-unready' : ''}`} role="status">
        <div className="ai-active-banner-info">
          {aiReady === false ? (
            <>
              <Sparkles size={15} />
              <strong>{t('AI 自检修复')}</strong>
              <span className="ai-banner-subcopy">
                {aiEngineState.readyAgentNames.length > 0
                  ? t('检测到本机可用 {0}，在下方选中即可一键排查修复播放异常', [aiEngineState.readyAgentNames.slice(0, 2).join(' / ')])
                  : t('选择本机 AI 工具或填写云端 API Key，即可一键排查播放异常并生成修复方案')}
              </span>
            </>
          ) : activeSummary ? (
            <>
              <Check size={14} />
              <span>{t('当前 AI 助手：')}</span>
              <strong>{t(activeSummary.name)}</strong>
              {(activeSummary.commandSummary || activeSummary.kindLabel) && (
                <span className="strategy-engine-chip">{t(activeSummary.commandSummary || activeSummary.kindLabel)}</span>
              )}
            </>
          ) : (
            <>
              <Sparkles size={15} />
              <strong>{t('AI 自检修复')}</strong>
              <span className="ai-banner-subcopy">{t('自动检测播放线路并排查异常，支持本机 AI 工具与云端模型')}</span>
            </>
          )}
        </div>
        <div className="ai-active-banner-actions">
          {aiReady === false ? (
            <button type="button" className="btn btn-primary btn-sm" onClick={scrollToAiEngine}>
              <Settings size={14} />
              {t('配置 AI 引擎')}
            </button>
          ) : (
            <>
              <button type="button" className="btn btn-outline btn-sm" disabled={aiDiagnoseBusy} onClick={scrollToAiEngine}>
                <Settings size={13} />
                {t('切换引擎')}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={aiDiagnoseBusy || aiApplyBusy}
                onClick={runAiHeal}
              >
                <Sparkles size={14} />
                {t(aiDiagnoseBusy ? 'AI 自检中…' : 'AI 自检修复')}
              </button>
            </>
          )}
        </div>
      </div>

      {aiDiagnoseBusy && aiProgress && (
        <div className="strategy-progress-panel" role="status" aria-live="polite">
          <div className="strategy-progress-head">
            <span className="strategy-pulse-dot" aria-hidden="true" />
            <div className="strategy-progress-title">
              <strong>
                {t('正在使用 {0} 执行播放自检', [
                  t(aiProgress.engine?.name || activeSummary?.name || 'AI 引擎'),
                ])}
              </strong>
              <small>
                {t(aiProgress.engine?.commandSummary || activeSummary?.commandSummary || '')}
                {`${(aiProgress.engine?.commandSummary || activeSummary?.commandSummary) ? ' · ' : ''}${t('已耗时 {0} 秒', [aiElapsedSec])}`}
              </small>
            </div>
            {api?.aiCancelDiagnose && (
              <button type="button" className="btn btn-outline btn-sm" onClick={cancelAiHeal}>
                {t('取消')}
              </button>
            )}
          </div>
          <ol className="strategy-step-list">
            {aiProgress.steps.map((step, index) => (
              <li key={step.id} className={`is-${step.status}`}>
                <span className="strategy-step-badge" aria-hidden="true">
                  {step.status === 'done' ? '✓' : step.status === 'fail' ? '✕' : step.status === 'warn' ? '!' : step.status === 'skipped' ? '–' : index + 1}
                </span>
                <span className="strategy-step-copy">
                  <strong>{t(step.label)}</strong>
                  {step.detail && <small>{t(step.detail)}</small>}
                </span>
              </li>
            ))}
          </ol>
          {aiProgress.routeProbes?.length > 0 && (
            <div className="strategy-route-pills" aria-label={t('线路检测结果')}>
              {aiProgress.routeProbes.map(r => (
                <span key={r.id} className={`strategy-route-pill ${r.ok ? 'is-ok' : r.skipped ? 'is-skip' : 'is-fail'}`}>
                  <code>{r.id}</code>
                  <em>{r.ok ? `${r.quality || 'OK'} · ${r.elapsedMs}ms` : (r.code || 'FAIL')}</em>
                </span>
              ))}
            </div>
          )}
          {aiProgress.agentTrace?.length > 0 && (
            <ul className="strategy-trace-list" aria-label={t('AI 排查步骤记录')}>
              {aiProgress.agentTrace.map((item, idx) => (
                <li key={`${item.turn}-${idx}`} className={item.ok ? 'is-ok' : 'is-fail'}>
                  <span className="strategy-trace-tag">{`#${item.turn} ${t(AGENT_ACTION_LABELS[item.action] || item.action)}`}</span>
                  <span className="strategy-trace-summary">{t(item.summary)}</span>
                  {item.elapsedMs > 0 && <small>{`${item.elapsedMs}ms`}</small>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {aiResult && (
        <div className="strategy-ai-panel" role="region" aria-label={t('AI 自检修复结果')}>
          <div className="strategy-ai-head">
            <strong>{t('AI 播放诊断结论')}</strong>
            <span className="strategy-engine-chip">
              {t('使用引擎：{0}', [
                `${t(aiResult.engine?.name || activeSummary?.name || 'AI')}${aiResult.engine?.commandSummary ? ` · ${aiResult.engine.commandSummary}` : (aiResult.engineModel ? ` · ${aiResult.engineModel}` : '')}`,
              ])}
            </span>
            {aiResult.elapsedMs > 0 && (
              <small>{t('耗时 {0} 秒', [(aiResult.elapsedMs / 1000).toFixed(1)])}</small>
            )}
            <button type="button" className="btn btn-outline btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setAiResult(null)}>
              {t('收起')}
            </button>
          </div>
          {aiResult.diagnosticsContext?.routeProbes?.length > 0 && (
            <div className="strategy-route-pills" aria-label={t('线路检测结果')}>
              {aiResult.diagnosticsContext.routeProbes.map(r => (
                <span key={r.id} className={`strategy-route-pill ${r.ok ? 'is-ok' : r.skipped ? 'is-skip' : 'is-fail'}`}>
                  <code>{r.id}</code>
                  <em>{r.ok ? `${r.quality || 'OK'} · ${r.elapsedMs}ms` : (r.code || 'FAIL')}</em>
                </span>
              ))}
            </div>
          )}
          <p className="strategy-ai-diagnosis">{aiResult.diagnosis}</p>
          {aiResult.agentTrace?.length > 1 && (
            <details className="strategy-trace-details">
              <summary>{t('查看 AI {0} 步排查记录', [aiResult.turnsUsed || aiResult.agentTrace.length])}</summary>
              <ul className="strategy-trace-list">
                {aiResult.agentTrace.map((item, idx) => (
                  <li key={`${item.turn}-${idx}`} className={item.ok ? 'is-ok' : 'is-fail'}>
                    <span className="strategy-trace-tag">{`#${item.turn} ${t(AGENT_ACTION_LABELS[item.action] || item.action)}`}</span>
                    <span className="strategy-trace-summary">{t(item.summary)}</span>
                    {item.elapsedMs > 0 && <small>{`${item.elapsedMs}ms`}</small>}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {aiResult.suggestions?.length > 0 && (
            <ul className="strategy-ai-suggestions">
              {aiResult.suggestions.map((item, idx) => <li key={idx}>{item}</li>)}
            </ul>
          )}
          {aiResult.validationError && (
            <div className="proxy-test-result fail" role="alert">
              <AlertCircle size={14} />
              <span>{t('候选方案未通过安全校验：{0}', [aiResult.validationError])}</span>
            </div>
          )}
          {aiResult.candidatePolicy && (
            <div className="strategy-candidate-box">
              <div className="strategy-fp-row">
                <span>{t('方案编号')}</span>
                <code>#{aiResult.shortFingerprint}</code>
              </div>
              <StrategyDiffList diff={aiResult.diff} />
              {aiResult.sandbox && (
                <div className={`proxy-test-result ${aiResult.sandbox.ok ? 'ok' : 'fail'}`} role="status">
                  {aiResult.sandbox.ok ? <Check size={14} /> : <AlertCircle size={14} />}
                  <span>
                    {aiResult.sandbox.ok
                      ? t('试播验证通过：已连上 {0}{1}{2}（{3}ms）', [
                        aiResult.sandbox.playback?.matchedRoute || 'app',
                        aiResult.sandbox.playback?.quality ? ` · ${aiResult.sandbox.playback.quality}` : '',
                        aiResult.sandbox.playback?.streamVerified ? t(' · 画面可正常加载') : '',
                        aiResult.sandbox.playback?.elapsedMs || 0,
                      ])
                      : t('试播验证未通过：{0}', [aiResult.sandbox.error || t('未取得有效视频流')])}
                  </span>
                </div>
              )}
              <div className="source-pack-actions" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!aiResult.canApply || aiApplyBusy || aiDiagnoseBusy}
                  onClick={applyAiStrategy}
                >
                  {t(aiApplyBusy ? '正在应用…' : '应用此修复方案')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {aiNotice && <p className="source-pack-message" role="status" style={{ marginTop: 0, marginBottom: 10 }}>{t(aiNotice)}</p>}
      {aiError && <p className="alert alert-error" role="alert" style={{ marginTop: 0, marginBottom: 10 }}>{t(aiError)}</p>}
    </div>
  ) : null;

  const toolCards = [
    {
      id: 'fix-proxy',
      title: '修复本地代理',
      desc: '清理影响本地播放的代理拦截',
      actionLabel: '修复',
      onClick: runFixLoopbackProxy,
      visible: Boolean(api?.fixLoopbackProxy),
    },
    {
      id: 'firewall',
      title: '防火墙设置',
      desc: '打开系统防火墙，允许应用联网',
      actionLabel: '打开',
      onClick: runFirewall,
      visible: Boolean(api?.openFirewallSettings),
    },
    {
      id: 'relink',
      title: '扫描重连下载',
      desc: '找回移动或改名后的本地视频',
      actionLabel: '扫描',
      onClick: runRelink,
      visible: Boolean(api?.relinkDownloads),
    },
    {
      id: 'fingerprint',
      title: '切换设备指纹',
      desc: '更换匿名设备标识并清空受限缓存',
      actionLabel: '切换',
      onClick: runRotateFingerprint,
      visible: Boolean(api?.rotateDeviceFingerprint),
    },
  ].filter(item => item.visible);

  const content = (
    <div className="settings-group diagnostics-group diag-main-group" style={standalone ? { borderBottom: 'none', paddingBottom: 0, marginBottom: 0 } : undefined}>
      <div className="diag-section-head">
        <div className="source-pack-heading" style={{ marginBottom: 0 }}>
          <Activity size={18} />
          <h3>{t('播放诊断与本地维护')}</h3>
        </div>
        {onOpenStrategyCenter && (
          <button type="button" className="btn btn-outline btn-sm" onClick={onOpenStrategyCenter}>
            <Shield size={14} />
            {t('取源策略中心')}
          </button>
        )}
      </div>
      {aiTopSection}

      <div className="diag-decode-bar">
        <div className="diag-decode-copy">
          <strong>{t('软解后端')}</strong>
          <small>{t('画面黑屏或花屏时自动使用的软件解码方式')}</small>
        </div>
        <div className="diag-decode-controls">
          <select
            className="input-field diag-decode-select"
            aria-label={t('软解后端')}
            value={softBackend}
            onChange={(e) => handleBackendChange(e.target.value)}
          >
            {SOFT_BACKENDS.map((mode) => (
              <option key={mode} value={mode}>{t(BACKEND_LABELS[mode])}</option>
            ))}
          </select>
          <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={runResetHevc}>
            {t('重置 HEVC 缓存')}
          </button>
        </div>
      </div>

      <div className="diag-tools-section">
        <div className="diag-tools-head">
          <div className="diag-tools-head-copy">
            <strong>{t('本地排障工具')}</strong>
            <small>{t('按需检查或修复本地网络代理、防火墙与已下载视频')}</small>
          </div>
          <button type="button" className="btn btn-outline btn-sm diag-run-btn" disabled={busy || !api?.diagnoseLocalPlay} onClick={() => runDiagnose()}>
            <RefreshCw size={14} className={busy ? 'spin' : undefined} />
            {t(busy ? '诊断中...' : '一键诊断')}
          </button>
        </div>

        <div className="diag-tools-grid">
          {toolCards.map((tool) => (
            <button
              key={tool.id}
              type="button"
              className="diag-tool-card"
              disabled={busy}
              onClick={tool.onClick}
            >
              <span className="diag-tool-copy">
                <strong>{t(tool.title)}</strong>
                <small>{t(tool.desc)}</small>
              </span>
              <span className="diag-tool-action">{t(tool.actionLabel)}</span>
            </button>
          ))}
        </div>
      </div>

      {notice && <p className="settings-hint diag-notice" role="status">{t(notice)}</p>}

      {report?.checks?.length > 0 && (
        <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
          {report.summary && (
            <div
              className={`proxy-test-result ${report.overall === 'ok' ? 'ok' : report.overall === 'warn' ? 'warn' : 'fail'}`}
              role="status"
              style={{ fontWeight: 600 }}
            >
              {report.overall === 'ok' ? <Check size={15} /> : <AlertCircle size={15} />}
              <span>{t(report.summary)}</span>
            </div>
          )}
          {report.checks.map((item) => (
            <div
              key={item.id}
              className={`proxy-test-result ${item.status === 'ok' ? 'ok' : item.status === 'warn' ? 'warn' : 'fail'}`}
              style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10 }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {item.status === 'ok' ? <Check size={14} /> : <AlertCircle size={14} />}
                  <span><b>{t(item.name)}</b>：{t(item.detail)}</span>
                </div>
                {item.suggestion && (
                  <div style={{ paddingLeft: 20, fontSize: 12, opacity: 0.88 }}>
                    {t('说明 / 建议：')}{t(item.suggestion)}
                  </div>
                )}
              </div>
              {item.action === 'fix-loopback-proxy' && api?.fixLoopbackProxy && (
                <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={runFixLoopbackProxy}>
                  {t('立即修复')}
                </button>
              )}
              {item.action === 'reset-hevc-cache' && (
                <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={runResetHevc}>
                  {t('重置缓存')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  if (!standalone) return content;

  return (
    <div className="settings-container" ref={pageRef}>
      <div className="settings-header duplicate-page-title">
        <Activity size={22} />
        <div>
          <h2>{t('播放诊断')}</h2>
          <p className="page-description">{t('检查网络连接、视频解码、本地组件与播放缓存，快速排查播放与下载异常。')}</p>
        </div>
      </div>
      <section className="settings-card diag-main-card" aria-label={t('播放诊断')}>
        {content}
      </section>
      <AiEngineSettings onEngineStateChange={handleEngineStateChange} />
    </div>
  );
}
