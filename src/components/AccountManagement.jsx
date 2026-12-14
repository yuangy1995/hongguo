import { t, useLanguage } from '../i18n';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Check, User, X } from './icons';
import './AccountManagement.css';

export default function AccountManagement({ loginDialog = true }) {
  useLanguage();
  const [qr, setQr] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [busy, setBusy] = useState(loginDialog);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const generation = useRef(0);
  const pollTimer = useRef(null);
  const qrActive = useRef(false);
  const qrIdRef = useRef('');
  const visibleQr = qr && (!loginDialog || secondsLeft > 0);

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

  const feedback = <>
    {status && <p className="account-page-status" role="status">{t(status)}</p>}
    {error && <div className="history-error" role="alert"><span>{t(error)}</span></div>}
  </>;

  return <div className="account-page">
    <section className={loginDialog ? 'account-login-panel' : 'account-card'} data-signed-in={false} aria-label={t("红果账号状态")}>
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
    </section>
  </div>;
}

export function AccountSidebar({ onCheckpoint }) {
  useLanguage();
  const [account, setAccount] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const dialog = useRef(null);
  const request = useRef(0);

  useEffect(() => {
    const read = async () => {
      const version = ++request.current;
      try {
        const value = await window.electronAPI.getAccountStatus();
        if (version === request.current) setAccount(value);
      } catch {
        if (version === request.current) setAccount({ error: true });
      }
    };
    void read();
    const unsubscribe = window.electronAPI.onAccountUpdated?.(result => {
      if (result?.signedIn) setOpen(false);
      if (result?.error) setFeedback(result.error);
      if (result?.storageWarning) setFeedback(result.storageWarning);
      void read();
    });
    return () => { request.current++; unsubscribe?.(); };
  }, []);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    return () => { if (element?.open) element.close(); };
  }, [open]);

  const logout = async () => {
    setBusy(true); setFeedback('');
    try {
      await onCheckpoint?.();
      const result = await window.electronAPI.logoutAccount();
      if (!result?.success) throw new Error(result?.error || '退出账号失败，请重试');
      request.current++;
      setAccount(result);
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
        <User size={16} />
        {account?.signedIn && <span className="sidebar-account-badge sidebar-account-badge-valid"><Check size={9} /></span>}
        {account?.expired && <span className="sidebar-account-badge sidebar-account-badge-expired"><AlertCircle size={9} /></span>}
      </span>
      <div><strong title={nickname || t('红果账号')}>{nickname || t('红果账号')}</strong>
        {!account?.signedIn && <small data-expired={account?.expired === true}>{t(statusHint)}</small>}
      </div>
    </div>
    {account && (account.signedIn
      ? <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={logout}>{t(busy ? '正在退出…' : '退出账号')}</button>
      : <button type="button" className="btn btn-outline btn-sm" aria-haspopup="dialog" onClick={() => { setFeedback(''); setOpen(true); }}>{t(account.expired ? '重新登录' : '登录')}</button>)}
    {feedback && <p className="sidebar-account-feedback" role="status">{t(feedback)}</p>}
    {open && <dialog className="account-login-dialog" ref={dialog} aria-label={t('红果账号登录')} onCancel={event => { event.preventDefault(); setOpen(false); }}>
      <button className="btn btn-outline btn-sm account-dialog-close" type="button" aria-label={t('关闭')} onClick={() => setOpen(false)}><X size={16} /></button>
      <AccountManagement loginDialog />
    </dialog>}
  </div>;
}
