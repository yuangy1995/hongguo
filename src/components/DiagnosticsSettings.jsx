import React, { useState } from 'react';
import { t, useLanguage } from '../i18n';
import { SOFT_BACKENDS, normalizeSoftBackend, writeHevcWebCodecsCache } from '../softwareVideo.mjs';
import { RefreshCw, Check, AlertCircle, Activity } from './icons';
import './Settings.css';

const BACKEND_LABELS = {
  auto: '自动（WebCodecs 优先，异常回退 WASM）',
  webcodecs: '强制 WebCodecs',
  wasm: '仅 WASM 软解',
};

export default function DiagnosticsSettings() {
  useLanguage();
  const api = window.electronAPI;
  const [softBackend, setSoftBackend] = useState(() => {
    try { return normalizeSoftBackend(localStorage.getItem('hongguo.softBackend')); }
    catch { return 'auto'; }
  });
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState(null);
  const [notice, setNotice] = useState('');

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

  const runDiagnose = async () => {
    if (busy || !api?.diagnoseLocalPlay) return;
    setNotice('');
    setReport(null);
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

  const runFirewall = async () => {
    try {
      const result = await api.openFirewallSettings();
      setNotice(result?.message || result?.error || '');
    } catch (error) {
      setNotice(error?.message || '诊断失败');
    }
  };

  const runResetHevc = () => {
    writeHevcWebCodecsCache(null);
    setNotice('已重置 HEVC/WebCodecs 探测缓存，下次软解播放将重新探测');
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
      const summary = Array.isArray(res.actions) && res.actions.length ? res.actions.map(action => t(action)).join('；') : t('已尝试修复回环代理');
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

  return (
    <div className="settings-container">
      <div className="settings-header">
        <Activity size={22} />
        <div>
          <h2>{t('播放诊断')}</h2>
          <p className="page-description">{t('检查本地回环代理、硬解/软解状态、FFmpeg 与播放缓存，排查播放与下载异常。')}</p>
        </div>
      </div>
      <section className="settings-card" aria-label={t('播放诊断')}>
        <div className="settings-group diagnostics-group">
          <div className="diagnostics-actions">
            <label className="diagnostics-backend">
              <span>{t('软解后端')}</span>
              <select
                className="input-field"
                value={softBackend}
                onChange={(e) => handleBackendChange(e.target.value)}
              >
                {SOFT_BACKENDS.map((mode) => (
                  <option key={mode} value={mode}>{t(BACKEND_LABELS[mode])}</option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-outline" disabled={busy} onClick={runResetHevc}>
              {t('重置 HEVC 缓存')}
            </button>
          </div>
          <div className="diagnostics-actions">
            <button type="button" className="btn btn-outline" disabled={busy || !api?.diagnoseLocalPlay} onClick={runDiagnose}>
              <RefreshCw size={14} />
              {t(busy ? '诊断中...' : '一键诊断')}
            </button>
            {api?.openFirewallSettings && (
              <button type="button" className="btn btn-outline" disabled={busy} onClick={runFirewall}>
                {t('防火墙设置')}
              </button>
            )}
          </div>
          {notice && <p className="settings-hint" role="status">{t(notice)}</p>}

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
                    {item.action === 'fix-loopback-proxy' && api?.fixLoopbackProxy && (
                      <div style={{ paddingLeft: 20, marginTop: 4 }}>
                        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={runFixLoopbackProxy}>
                          {t('立即修复')}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
