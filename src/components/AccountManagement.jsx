import { t, useLanguage, getLanguage } from '../i18n';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Check, User, X } from './icons';
import './AccountManagement.css';

const LOGIN_REGION_STORAGE_KEY = 'hongguo:login-region-code';
const FALLBACK_LOGIN_REGIONS = [
  { code: '86', name: '中国大陆', min: 11, max: 11 },
  { code: '852', name: '中国香港', min: 8, max: 8 },
  { code: '853', name: '中国澳门', min: 8, max: 8 },
  { code: '886', name: '中国台湾', min: 9, max: 10 },
];

export default function AccountManagement({ loginDialog = true }) {
  useLanguage();
  const supportsSmsLogin = !!(window.electronAPI?.sendAccountSmsCode && window.electronAPI?.loginAccountSms);
  const [loginMode, setLoginMode] = useState('qr');
  const [regions, setRegions] = useState(FALLBACK_LOGIN_REGIONS);
  const [regionCode, setRegionCode] = useState(() => {
    try { return window.localStorage?.getItem(LOGIN_REGION_STORAGE_KEY) || '86'; }
    catch { return '86'; }
  });
  const [phone, setPhone] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [smsCooldown, setSmsCooldown] = useState(0);
  const [smsSending, setSmsSending] = useState(false);
  const [smsLoggingIn, setSmsLoggingIn] = useState(false);
  const [mfa, setMfa] = useState(null);
  const [mfaVerifying, setMfaVerifying] = useState(false);
  const [qr, setQr] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [busy, setBusy] = useState(loginDialog);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const generation = useRef(0);
  const pollTimer = useRef(null);
  const qrActive = useRef(false);
  const qrIdRef = useRef('');
  const cooldownTimer = useRef(null);
  const mfaPollTimer = useRef(null);
  const mfaGeneration = useRef(0);
  const visibleQr = qr && (!loginDialog || secondsLeft > 0);
  const currentRegion = regions.find(item => item.code === regionCode) || regions[0] || FALLBACK_LOGIN_REGIONS[0];
  const phoneDigits = phone.replace(/\D/g, '');
  const phoneValid = phoneDigits.length >= currentRegion.min && phoneDigits.length <= currentRegion.max + 1;
  const codeValid = /^\d{4,8}$/.test(smsCode.trim());

  const finishLogin = ({ status: nextStatus = '', error: nextError = '' }) => {
    generation.current++;
    clearTimeout(pollTimer.current);
    qrIdRef.current = '';
    setQr(null);
    setBusy(false);
    setStatus(nextStatus);
    setError(nextError);
  };

  const schedulePoll = (loginId, token, expiresAt) => {
    clearTimeout(pollTimer.current);
    pollTimer.current = setTimeout(async () => {
      if (token !== generation.current) return;
      try {
        const result = await window.electronAPI.pollAccountLogin?.(loginId);
        if (token !== generation.current) return;
        if (!result?.success) throw new Error(result?.error || '扫码状态读取失败');
        if (result.status === 'signed-in') {
          qrActive.current = false;
          finishLogin({ status: result.storageWarning || '登录成功' });
          return;
        }
        if (result.status === 'cancelled') { finishLogin({ status: '扫码已取消' }); return; }
        if (result.status === 'expired' || (loginDialog && Date.now() >= expiresAt)) {
          if (loginDialog) void beginLogin();
          else {
            qrActive.current = false;
            finishLogin({ error: '二维码已过期，请重新获取。' });
          }
          return;
        }
        setStatus('等待手机确认扫码登录…');
        schedulePoll(loginId, token, expiresAt);
      } catch (failure) {
        if (token === generation.current) {
          finishLogin({ error: failure.message || '扫码登录未完成，请重试' });
        }
      }
    }, loginDialog ? Math.max(0, Math.min(1000, expiresAt - Date.now())) : 1000);
  };

  const beginLogin = async () => {
    const token = ++generation.current;
    clearTimeout(pollTimer.current);
    qrActive.current = true;
    setQr(null);
    setBusy(true); setError(''); setStatus('正在获取红果登录二维码…');
    try {
      const result = await window.electronAPI.startAccountLogin?.();
      if (token !== generation.current) return;
      if (!result?.success) throw new Error(result?.error || '二维码获取失败');
      const now = Date.now();
      const expiresAt = result.expiresAt ?? now + result.expiresIn * 1000;
      if (loginDialog && (!Number.isFinite(expiresAt) || expiresAt <= now)) throw new Error('二维码获取失败，请重试');
      qrIdRef.current = result.loginId || '';
      setQr({ id: result.loginId, image: result.image, expiresAt });
      if (loginDialog) setSecondsLeft(Math.ceil((expiresAt - now) / 1000));
      setStatus(loginDialog ? '等待手机确认扫码登录…' : `请用手机红果 App 扫码，并在手机上确认登录。二维码约 ${result.expiresIn} 秒有效。`);
      schedulePoll(result.loginId, token, expiresAt);
    } catch (failure) {
      if (token === generation.current) {
        qrActive.current = false;
        finishLogin({ error: failure.message || '二维码获取失败，请重试' });
      }
    }
  };

  const cancelLogin = async () => {
    const id = qr?.id;
    qrActive.current = false;
    finishLogin({ status: '已取消扫码登录' });
    if (id) await window.electronAPI.cancelAccountLogin?.(id).catch(() => {});
  };

  useEffect(() => {
    const auto = loginDialog ? setTimeout(beginLogin, 0) : null;
    return () => {
      generation.current++;
      clearTimeout(auto);
      clearTimeout(pollTimer.current);
      if (loginDialog && qrActive.current) {
        const pendingId = qrIdRef.current || undefined;
        qrIdRef.current = '';
        void window.electronAPI.cancelAccountLogin?.(pendingId).catch(() => {});
      }
    };
  }, [loginDialog]);

  useEffect(() => {
    if (!loginDialog || !qr) return;
    let timer;
    const update = () => {
      const remaining = qr.expiresAt - Date.now();
      setSecondsLeft(Math.max(0, Math.ceil(remaining / 1000)));
      if (remaining > 0) timer = setTimeout(update, remaining % 1000 || 1000);
    };
    update();
    return () => clearTimeout(timer);
  }, [loginDialog, qr]);

  const stopMfaPolling = () => {
    mfaGeneration.current++;
    clearTimeout(mfaPollTimer.current);
    mfaPollTimer.current = null;
  };

  useEffect(() => {
    if (!supportsSmsLogin || loginMode !== 'sms' || !window.electronAPI?.getAccountLoginRegions) return undefined;
    let cancelled = false;
    window.electronAPI.getAccountLoginRegions().then(res => {
      if (!cancelled && res?.success && Array.isArray(res.regions) && res.regions.length) {
        setRegions(res.regions);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [supportsSmsLogin, loginMode]);

  useEffect(() => {
    if (smsCooldown <= 0) return undefined;
    clearTimeout(cooldownTimer.current);
    cooldownTimer.current = setTimeout(() => setSmsCooldown(prev => Math.max(0, prev - 1)), 1000);
    return () => clearTimeout(cooldownTimer.current);
  }, [smsCooldown]);

  useEffect(() => () => {
    stopMfaPolling();
    clearTimeout(cooldownTimer.current);
  }, []);

  const switchLoginMode = nextMode => {
    if (loginMode === nextMode) return;
    setError('');
    setStatus('');
    if (nextMode === 'sms') {
      generation.current++;
      clearTimeout(pollTimer.current);
      if (qrActive.current) {
        const pendingId = qrIdRef.current || qr?.id || undefined;
        qrActive.current = false;
        qrIdRef.current = '';
        void window.electronAPI.cancelAccountLogin?.(pendingId).catch(() => {});
      }
      setQr(null);
      setBusy(false);
    } else {
      stopMfaPolling();
      setMfa(null);
      void window.electronAPI.cancelAccountSmsLogin?.().catch(() => {});
      if (loginDialog) void beginLogin();
    }
    setLoginMode(nextMode);
  };

  const sendSmsCode = async () => {
    if (!phoneValid || smsSending || smsCooldown > 0 || !window.electronAPI?.sendAccountSmsCode) return;
    setSmsSending(true);
    setError('');
    setStatus('正在发送短信验证码…');
    try {
      const result = await window.electronAPI.sendAccountSmsCode({ regionCode: currentRegion.code, phone: phoneDigits });
      if (result?.status === 'cancelled') { setStatus(''); return; }
      if (!result?.success) {
        if (result?.retryAfter > 0) setSmsCooldown(Math.max(1, Math.round(Number(result.retryAfter))));
        setStatus('');
        setError(result?.error || '发送验证码失败，可在手机红果 App 获取验证码后直接填回此处登录');
        return;
      }
      setSmsCooldown(Math.max(1, Math.round(Number(result.retryAfter) || 60)));
      setStatus('短信验证码已发送，请查收并输入后点击登录。');
    } catch (failure) {
      setStatus('');
      setError(failure.message || '发送验证码失败，可在手机红果 App 获取验证码后直接填回此处登录');
    } finally {
      setSmsSending(false);
    }
  };

  const verifyMfaOnce = async (token, manual = false, failCount = 0) => {
    if (!window.electronAPI?.verifyAccountSmsMfa) return;
    clearTimeout(mfaPollTimer.current);
    mfaPollTimer.current = null;
    if (manual) setMfaVerifying(true);
    try {
      const result = await window.electronAPI.verifyAccountSmsMfa();
      if (token !== mfaGeneration.current) return;
      if (result?.status === 'cancelled') { stopMfaPolling(); return; }
      if (!result?.success) {
        if (manual) {
          setError(result?.error || '短信验证尚未完成，请稍后重试');
        } else if (failCount < 5) {
          mfaPollTimer.current = setTimeout(() => { void verifyMfaOnce(token, false, failCount + 1); }, 3000);
        }
        return;
      }
      if (result.status === 'signed-in') {
        stopMfaPolling();
        setMfa(null);
        setSmsCode('');
        setError('');
        setStatus(result.storageWarning || '登录成功');
        return;
      }
      if (result.status === 'expired') {
        stopMfaPolling();
        setMfa(null);
        setError('验证已过期，请重新获取验证码登录。');
        return;
      }
      if (manual) setStatus('尚未收到验证结果，请在手机发送短信后稍等片刻再试。');
      mfaPollTimer.current = setTimeout(() => { void verifyMfaOnce(token, false, 0); }, 3000);
    } catch (failure) {
      if (token === mfaGeneration.current && manual) {
        setError(failure.message || '验证失败，请稍后重试');
      }
    } finally {
      if (manual && token === mfaGeneration.current) setMfaVerifying(false);
    }
  };

  const submitSmsLogin = async event => {
    event?.preventDefault?.();
    if (!phoneValid || !codeValid || smsLoggingIn || !window.electronAPI?.loginAccountSms) return;
    stopMfaPolling();
    setSmsLoggingIn(true);
    setError('');
    setStatus('正在验证短信登录…');
    try {
      const result = await window.electronAPI.loginAccountSms({
        regionCode: currentRegion.code,
        phone: phoneDigits,
        code: smsCode.trim(),
      });
      if (result?.status === 'cancelled') { setStatus(''); return; }
      if (!result?.success) {
        setStatus('');
        setError(result?.error || '短信登录失败，请检查手机号和验证码');
        return;
      }
      if (result.status === 'mfa_required' && result.verification) {
        setMfa(result.verification);
        setStatus('请用该手机号发送指定短信完成安全验证。');
        const token = ++mfaGeneration.current;
        mfaPollTimer.current = setTimeout(() => { void verifyMfaOnce(token, false, 0); }, 3000);
        return;
      }
      if (result.status === 'signed-in') {
        setMfa(null);
        setSmsCode('');
        setStatus(result.storageWarning || '登录成功');
      }
    } catch (failure) {
      setStatus('');
      setError(failure.message || '短信登录失败，请重试');
    } finally {
      setSmsLoggingIn(false);
    }
  };

  const feedback = <>
    {status && <p className="account-page-status" role="status">{t(status)}</p>}
    {error && <div className="history-error" role="alert"><span>{t(error)}</span></div>}
  </>;

  return <div className="account-page">
    <section className={loginDialog ? 'account-login-panel' : 'account-card'} data-signed-in={false} aria-label={t("红果账号状态")}>
      {supportsSmsLogin && <div className="account-login-modes" role="tablist" aria-label={t("登录方式")}>
        <button type="button" role="tab" aria-selected={loginMode === 'qr'} onClick={() => switchLoginMode('qr')}>{t("扫码登录")}</button>
        <button type="button" role="tab" aria-selected={loginMode === 'sms'} onClick={() => switchLoginMode('sms')}>{t("手机号登录")}</button>
      </div>}
      {loginMode === 'sms' && supportsSmsLogin ? <form className="account-sms-form" onSubmit={submitSmsLogin}>
        <div className="account-login-copy">
          <h3>{t("手机号短信登录")}</h3>
          <p>{t("支持中国大陆及海外区号；若未收到验证码，可在手机红果 App 获取后直接填回此处登录。")}</p>
        </div>
        <div className="account-sms-fields">
          <div className="account-sms-phone-row">
            <select className="input-field account-region-select" aria-label={t("国家或地区区号")} value={currentRegion.code}
              disabled={smsLoggingIn || Boolean(mfa)} onChange={event => {
                const nextCode = event.target.value;
                setRegionCode(nextCode);
                try { window.localStorage?.setItem(LOGIN_REGION_STORAGE_KEY, nextCode); } catch {}
              }}>
              {regions.map(item => <option key={item.code} value={item.code}>{t(item.name)} +{item.code}</option>)}
            </select>
            <input className="input-field account-phone-input" type="tel" value={phone}
              disabled={smsLoggingIn || Boolean(mfa)} maxLength={Math.max(24, currentRegion.max + 10)}
              placeholder={currentRegion.min === currentRegion.max
                ? t("请输入 {0} 位手机号", [currentRegion.max])
                : t("请输入 {0}~{1} 位手机号", [currentRegion.min, currentRegion.max])}
              onChange={event => setPhone(event.target.value)} />
          </div>
          <div className="account-sms-code-row">
            <input className="input-field account-code-input" type="text" inputMode="numeric" value={smsCode}
              disabled={smsLoggingIn || Boolean(mfa)} maxLength={8} placeholder={t("请输入短信验证码")}
              onChange={event => setSmsCode(event.target.value.replace(/\D/g, '').slice(0, 8))} />
            <button type="button" className="btn btn-outline btn-sm" disabled={!phoneValid || smsSending || smsCooldown > 0 || Boolean(mfa)}
              onClick={sendSmsCode}>{t(smsSending ? '发送中…' : smsCooldown > 0 ? '{0} 秒后重发' : '获取验证码', [smsCooldown])}</button>
          </div>
        </div>
        {mfa && <div className="account-mfa-box" role="status">
          <h4>{t("需要发送短信验证")}</h4>
          <p>{t("请用当前手机号发送以下内容至指定号码，发送后会自动确认：")}</p>
          <div className="account-mfa-row"><span>{t("收信号码")}</span><code>{mfa.destination}</code></div>
          <div className="account-mfa-row"><span>{t("短信内容")}</span><code>{mfa.content}</code></div>
          <div className="account-page-actions">
            <button type="button" className="btn btn-primary btn-sm" disabled={mfaVerifying}
              onClick={() => void verifyMfaOnce(mfaGeneration.current, true, 0)}>{t(mfaVerifying ? '确认中…' : '我已发送短信')}</button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => {
              stopMfaPolling();
              setMfa(null);
              void window.electronAPI.cancelAccountSmsLogin?.().catch(() => {});
            }}>{t("取消验证")}</button>
          </div>
        </div>}
        {feedback}
        {!mfa && <div className="account-page-actions">
          <button className="btn btn-primary" type="submit" disabled={!phoneValid || !codeValid || smsLoggingIn}>
            {t(smsLoggingIn ? '正在登录…' : '短信登录')}
          </button>
        </div>}
      </form> : <>
      <div className="account-login-copy">
        {!loginDialog && <span className="account-avatar" aria-hidden="true"><User size={22} /></span>}
        <h3>{t("扫码登录")}</h3>
        {loginDialog && visibleQr && <p>{t("手机红果 App → 我的 → 扫一扫")}</p>}
      </div>
      {visibleQr && <div className="account-qr">
        <img src={qr.image} alt={t("红果登录二维码")} />
        {loginDialog ? <time dateTime={`PT${secondsLeft}S`}>{t("有效期剩余 {0} 秒", [secondsLeft])}</time>
          : <span>{t("手机红果 App → 我的 → 扫一扫")}</span>}
      </div>}
      {loginDialog && feedback}
      <div className="account-page-actions">
        {qr ? <button className="btn btn-outline" type="button" onClick={cancelLogin}>{t("取消扫码")}</button>
          : <button className="btn btn-primary" type="button" disabled={busy} onClick={beginLogin}>{t(busy ? '正在获取二维码…' : '获取登录二维码')}</button>}
        <button className="btn btn-outline" type="button" disabled={busy && (!loginDialog || !qr)} onClick={async () => {
          try {
            setError('');
            if (loginDialog && qrActive.current) {
              qrActive.current = false;
              finishLogin({});
              setBusy(true);
              await window.electronAPI.cancelAccountLogin?.(qr?.id);
            }
            const result = await window.electronAPI.openAccountWebLogin();
            if (!result?.success) throw new Error(result?.error || '打开官网登录失败');
          } catch (failure) { setError(failure.message); }
          finally { if (loginDialog) setBusy(false); }
        }}>{t("使用官网登录")}</button>
      </div>
      {!loginDialog && feedback}
      </>}
    </section>
  </div>;
}

export function AccountSidebar({ onCheckpoint }) {
  useLanguage();
  const [account, setAccount] = useState(null);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [messagesState, setMessagesState] = useState({ groupType: 10, items: [], loading: false, error: '', hasMore: false, nextCursor: '' });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const dialog = useRef(null);
  const messagesDialog = useRef(null);
  const request = useRef(0);
  const msgRequest = useRef(0);
  const supportsMessages = !!window.electronAPI?.getAccountMessages;

  const loadUnread = () => {
    if (!window.electronAPI?.getAccountMessageUnread) return;
    window.electronAPI.getAccountMessageUnread().then(res => {
      if (res?.success && res?.signedIn !== false) setUnreadCount(Math.max(0, Number(res.counts?.total) || 0));
    }).catch(() => {});
  };

  const loadMessages = async (groupType = 10, append = false) => {
    if (!window.electronAPI?.getAccountMessages) return;
    const version = ++msgRequest.current;
    const cursor = append ? messagesState.nextCursor : '';
    setMessagesState(prev => ({ ...prev, groupType, loading: true, error: '', ...(append ? {} : { items: [], hasMore: false, nextCursor: '' }) }));
    try {
      const res = await window.electronAPI.getAccountMessages({ groupType, cursor });
      if (version !== msgRequest.current) return;
      if (!res?.success) throw new Error(res?.error || '读取消息失败，请稍后重试');
      setMessagesState(prev => ({
        groupType,
        loading: false,
        error: '',
        items: append ? [...prev.items, ...(res.items || [])] : (res.items || []),
        hasMore: res.hasMore === true,
        nextCursor: res.nextCursor || '',
      }));
    } catch (err) {
      if (version === msgRequest.current) {
        setMessagesState(prev => ({ ...prev, loading: false, error: err.message || '读取消息失败，请稍后重试' }));
      }
    }
  };

  useEffect(() => {
    const read = async () => {
      const version = ++request.current;
      try {
        const value = await window.electronAPI.getAccountStatus();
        if (version === request.current) {
          setAccount(value);
          if (value?.signedIn) loadUnread();
          else { setUnreadCount(0); setMessagesOpen(false); }
        }
      } catch {
        if (version === request.current) setAccount({ error: true });
      }
    };
    void read();
    const unsubscribe = window.electronAPI.onAccountUpdated?.(result => {
      if (result?.profileOnly && result.account) {
        setAccount(prev => prev ? { ...prev, signedIn: true, account: result.account } : prev);
        return;
      }
      if (result?.signedIn) setOpen(false);
      if (result?.error) setFeedback(result.error);
      if (result?.storageWarning) setFeedback(result.storageWarning);
      void read();
    });
    return () => { request.current++; msgRequest.current++; unsubscribe?.(); };
  }, []);

  const avatar = account?.account?.avatar || '';
  useEffect(() => { setAvatarFailed(false); }, [avatar, account?.account?.id]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, [open]);

  useLayoutEffect(() => {
    const element = messagesDialog.current;
    if (messagesOpen && element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, [messagesOpen]);

  const openMessages = () => {
    setMessagesOpen(true);
    void loadMessages(10, false);
    loadUnread();
  };

  const openSeriesFromMessage = async (seriesId) => {
    setMessagesOpen(false);
    try {
      let res = await window.electronAPI.playSeries?.({ seriesId, resume: true });
      if (!res?.success && res?.code === 'SERIES_NOT_FOUND' && window.electronAPI.searchResolve) {
        const resolved = await window.electronAPI.searchResolve(seriesId);
        if (resolved?.success) res = await window.electronAPI.playSeries?.({ seriesId, resume: true });
      }
      if (!res?.success) setFeedback(res?.error || '打开短剧失败，请重试');
    } catch (err) {
      setFeedback(err.message || '打开短剧失败，请重试');
    }
  };

  const logout = async () => {
    setBusy(true); setFeedback('');
    try {
      await onCheckpoint?.();
      const result = await window.electronAPI.logoutAccount();
      if (!result?.success) throw new Error(result?.error || '退出账号失败，请重试');
      request.current++;
      msgRequest.current++;
      setAccount(result);
      setUnreadCount(0);
      setMessagesOpen(false);
      setMessagesState({ groupType: 10, items: [], loading: false, error: '', hasMore: false, nextCursor: '' });
      setFeedback(result.warning || result.storageWarning || (result.syncIncomplete ? '部分进度未同步，已保留本机记录。' : ''));
    } catch (error) { setFeedback(error.message || '退出账号失败，请重试'); }
    finally { setBusy(false); }
  };

  const nickname = account?.account?.nickname?.trim();
  const authState = !account ? 'loading' : account.signedIn ? 'valid' : account.expired ? 'expired' : 'signed-out';
  const statusHint = !account ? '正在读取…' : account.expired ? '登录已失效，请重新登录' : account.signedIn ? '已登录' : account.error || account.success === false ? '登录状态暂时无法读取' : '未登录';

  return <div className="sidebar-account" data-auth-state={authState}>
    <div className="sidebar-account-status" role="status" aria-label={t(statusHint)} title={t(statusHint)}>
      <span className="sidebar-account-avatar" aria-hidden="true">
        {avatar && !avatarFailed
          ? <img src={avatar} alt="" referrerPolicy="no-referrer" onError={() => setAvatarFailed(true)} />
          : <User size={16} />}
        {account?.signedIn && <span className="sidebar-account-badge sidebar-account-badge-valid"><Check size={9} /></span>}
        {account?.expired && <span className="sidebar-account-badge sidebar-account-badge-expired"><AlertCircle size={9} /></span>}
      </span>
      <div><strong title={nickname || t('红果账号')}>{nickname || t('红果账号')}</strong>
        {!account?.signedIn && <small data-expired={account?.expired === true}>{t(statusHint)}</small>}
      </div>
    </div>
    {account && (account.signedIn
      ? <div className="sidebar-account-actions">
        {supportsMessages && <button type="button" className="btn btn-outline btn-sm sidebar-account-msg-btn" aria-haspopup="dialog" onClick={openMessages}>
          {t('消息')}{unreadCount > 0 && <span className="account-tab-badge" aria-label={t('{0} 条未读', [unreadCount])}>{unreadCount > 99 ? '99+' : unreadCount}</span>}
        </button>}
        <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={logout}>{t(busy ? '正在退出…' : '退出账号')}</button>
      </div>
      : <button type="button" className="btn btn-outline btn-sm" aria-haspopup="dialog" onClick={() => { setFeedback(''); setOpen(true); }}>{t(account.expired ? '重新登录' : '登录')}</button>)}
    {feedback && <p className="sidebar-account-feedback" role="status">{t(feedback)}</p>}
    {open && <dialog className="account-login-dialog" ref={dialog} aria-label={t('红果账号登录')} onCancel={event => { event.preventDefault(); setOpen(false); }}>
      <button className="btn btn-outline btn-sm account-dialog-close" type="button" aria-label={t('关闭')} onClick={() => setOpen(false)}><X size={16} /></button>
      <AccountManagement loginDialog />
    </dialog>}
    {messagesOpen && <dialog className="account-login-dialog account-messages-dialog" ref={messagesDialog} aria-label={t('账号消息')} onCancel={event => { event.preventDefault(); setMessagesOpen(false); }}>
      <button className="btn btn-outline btn-sm account-dialog-close" type="button" aria-label={t('关闭')} onClick={() => setMessagesOpen(false)}><X size={16} /></button>
      <div className="account-messages-panel">
        <div className="account-messages-head">
          <h3>{t('账号消息')}</h3>
          <div className="account-subtabs" role="group" aria-label={t('消息分类')}>
            {[[10, '全部'], [2, '评论与弹幕'], [3, '赞与收藏']].map(([group, label]) => (
              <button key={group} type="button" className={`btn btn-sm ${messagesState.groupType === group ? 'btn-primary' : 'btn-outline'}`}
                disabled={messagesState.loading} onClick={() => void loadMessages(group, false)}>{t(label)}</button>
            ))}
          </div>
        </div>
        {messagesState.error && <p className="history-error" role="alert">{t(messagesState.error)}</p>}
        {messagesState.loading && !messagesState.items.length ? <p className="account-history-empty" role="status">{t('正在读取互动消息…')}</p>
          : !messagesState.items.length ? <p className="account-history-empty">{t('暂时没有新的互动消息。')}</p>
          : <>
            <ul className="account-message-list">{messagesState.items.map(msg => <li key={msg.id || `${msg.createdAt}:${msg.content}`} className="account-message-item">
              <div className="account-message-head">
                <strong>{msg.senderName || t('红果用户')}</strong>
                <small>{msg.createdAt ? new Date(msg.createdAt).toLocaleString(getLanguage(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</small>
              </div>
              {msg.content && <p className="account-message-body">{msg.content}</p>}
              {msg.quote && <p className="account-message-quote">{msg.quote}</p>}
              {msg.seriesId && <button type="button" className="btn btn-outline btn-sm" onClick={() => void openSeriesFromMessage(msg.seriesId)}>{t('打开对应短剧')}</button>}
            </li>)}</ul>
            {messagesState.hasMore && <div className="account-load-more">
              <button type="button" className="btn btn-outline btn-sm" disabled={messagesState.loading} onClick={() => void loadMessages(messagesState.groupType, true)}>
                {t(messagesState.loading ? '加载中…' : '加载更多')}
              </button>
            </div>}
          </>}
      </div>
    </dialog>}
  </div>;
}
