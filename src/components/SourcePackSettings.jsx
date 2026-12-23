import { t, useLanguage } from '../i18n';
import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, RefreshCw, Shield } from './icons';
import './SourcePackSettings.css';

const DEFAULT_SOURCE_ORDER = ['openhongguo', 'sdk', 'app', 'web', 'app_race'];
const DEFAULT_DISABLED_SOURCES = ['app_race'];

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

export default function SourcePackSettings() {
  useLanguage();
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

  useEffect(() => {
    let active = true;
    const unsubscribe = window.electronAPI.onSourcePackStatus?.(next => {
      if (active) setStatus(next);
    });
    window.electronAPI.getSourcePackStatus?.().then(next => {
      if (!active) return;
      if (!next?.success) throw new Error(next?.error || '动态取源状态读取失败');
      setStatus(next);
      if (next.error) setError(next.error);
    }).catch(failure => {
      if (active) setError(failure.message || '动态取源状态读取失败，请重启软件后重试。');
    });
    window.electronAPI.getPlaybackSourceOrder?.().then(next => {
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
    return () => { active = false; unsubscribe?.(); };
  }, []);

  const run = async (kind, task, success) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(kind); setMessage(''); setError('');
    try {
      const result = await task();
      if (!result?.success) throw new Error(result?.error || '动态取源操作失败');
      setStatus(result);
      if (result.error) throw new Error(result.error);
      setMessage(success(result));
    } catch (failure) {
      setError(failure.message || '动态取源操作失败，请稍后重试');
    } finally {
      pending.current = false;
      setBusy('');
    }
  };

  const sourceLabel = status?.source === 'remote' ? '在线更新包' : '内置稳定包';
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
      const result = await window.electronAPI.setPlaybackSourceOrder({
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
    if (!window.electronAPI?.testPlaybackSource || testStates[id]?.status === 'testing') return;
    setTestStates(prev => ({ ...prev, [id]: { status: 'testing' } }));
    try {
      const res = await window.electronAPI.testPlaybackSource(id);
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
    <div className="source-pack-heading"><Shield size={18} /><h3 id="source-pack-title">{t("自动获取播放源")}</h3></div>
    <label className="proxy-switch-row">
      <input type="checkbox" checked={status?.enabled !== false} disabled={!status || !!busy}
        onChange={event => run('toggle', () => window.electronAPI.setSourcePackEnabled(event.target.checked),
          next => next.enabled ? '自动获取播放源已开启。' : '自动获取播放源已关闭，现有策略保持不变。')} />
      <span className="proxy-switch-text">{t("自动检查签名取源更新")}
        <em>{t("启动时及每 6 小时检查一次。只接受项目签名且通过格式校验的红果官方请求入口、字段和签名族，不会执行远端脚本。")}</em>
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
              disabled={isTesting || unavailable || !window.electronAPI?.testPlaybackSource}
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
    <div className="source-pack-status" role="status">
      <div><span>{t("当前策略")}</span><strong>{t(sourceLabel)}</strong></div>
      <div><span>{t("策略版本")}</span><strong>{status?.revision || 0}</strong></div>
      <div><span>{t("发布时间")}</span><strong>{status?.issuedAt ? new Date(status.issuedAt).toLocaleString() : t('内置默认')}</strong></div>
      <div><span>{t("最近检查")}</span><strong>{status?.lastCheckAt ? new Date(status.lastCheckAt).toLocaleString() : t('尚未检查')}</strong></div>
    </div>
    <div className="source-pack-actions">
      <button type="button" className="btn btn-outline" disabled={!status || !!busy || status.enabled === false}
        onClick={() => run('check', () => window.electronAPI.checkSourcePack(),
          next => next.updated ? ['已更新到策略第 {0} 版。', [next.revision]] : next.upToDate ? '当前已经是最新取源策略。' : '已读取取源策略。')}>
        <RefreshCw size={15} />{t(busy === 'check' ? '正在检查…' : '立即检查')}
      </button>
      <button type="button" className="btn btn-outline" disabled={!status?.canRollback || !!busy}
        onClick={() => run('rollback', () => window.electronAPI.rollbackSourcePack(),
          next => ['已回滚到策略第 {0} 版。', [next.revision]])}>
        {t(busy === 'rollback' ? '正在回滚…' : '回滚上一版')}
      </button>
    </div>
    {message && <p className="source-pack-message" role="status">{Array.isArray(message) ? t(message[0], message[1]) : t(message)}</p>}
    {error && <p className="alert alert-error" role="alert">{t(error)}</p>}
  </section>;
}
