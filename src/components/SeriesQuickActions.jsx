import React, { useEffect, useState } from 'react';
import { t, useLanguage } from '../i18n';
import { readLocalLibrary, saveLocalSeries, subscribeLocalLibrary } from '../localLibrary';

const HONGGUO_ID_RE = /^\d{6,30}$/;

export default function SeriesQuickActions({
  seriesId,
  title = '',
  cover = '',
  upcoming = false,
  reservationId = '',
  showLocalFavorite = true,
  showAccountFollow = true,
  showAccountReserve = false,
  size = 'sm',
  className = '',
  accountLibrary = null,
  onFeedback,
}) {
  useLanguage();
  const id = String(seriesId || '').trim();
  const isHongguo = HONGGUO_ID_RE.test(id);
  const [library, setLibrary] = useState(readLocalLibrary);
  const [busyAction, setBusyAction] = useState('');

  useEffect(() => subscribeLocalLibrary(setLibrary), []);

  if (!id) return null;

  const localItem = library.items.find(row => String(row.id) === id);
  const localFav = Boolean(localItem?.favorite);

  const signedIn = accountLibrary?.signedIn === true;
  const favItems = accountLibrary?.lists?.favorite?.items || [];
  const pendingRes = accountLibrary?.lists?.pendingReservations;
  const resItems = pendingRes?.loaded
    ? pendingRes.items
    : (accountLibrary?.lists?.reservation?.items || []).filter(row => !row.online);
  const accountFollowed = isHongguo && signedIn && favItems.some(row => String(row.id) === id);
  const reservedRow = isHongguo && signedIn
    ? resItems.find(row => String(row.id) === id || String(row.reservationId) === id || (reservationId && String(row.reservationId) === String(reservationId)))
    : null;
  const accountReserved = Boolean(reservedRow);

  const canFollow = showAccountFollow && isHongguo && signedIn && typeof accountLibrary?.change === 'function';
  const canReserve = (showAccountReserve || upcoming) && isHongguo && typeof accountLibrary?.change === 'function';
  const sizeClass = size === 'md' ? '' : ' btn-sm';

  const toggleLocalFavorite = () => {
    const next = !localFav;
    const saved = saveLocalSeries({ id, title: title || localItem?.title || '', cover: cover || localItem?.cover || '', favorite: next });
    setLibrary(saved);
    onFeedback?.(saved.error || t(next ? '已收藏到本机' : '已取消本机收藏'), saved.error ? 'error' : 'info');
  };

  const toggleAccountFollow = async () => {
    if (!canFollow || busyAction) return;
    setBusyAction('follow');
    try {
      const next = !accountFollowed;
      const res = await accountLibrary.change({
        kind: 'favorite',
        value: next,
        item: { id, title: title || '', cover: cover || '' },
      });
      if (res?.cancelled) return;
      if (!res?.success) {
        onFeedback?.(res?.error || t('追更操作失败，请重试'), 'error');
        return;
      }
      onFeedback?.(t(next ? '已加入红果账号追更' : '已取消红果账号追更'), 'info');
    } catch (error) {
      onFeedback?.(error?.message || t('追更操作失败，请重试'), 'error');
    } finally {
      setBusyAction('');
    }
  };

  const toggleAccountReserve = async () => {
    if (!canReserve || busyAction) return;
    if (!signedIn) {
      onFeedback?.(t('请先在左下角登录红果账号后再预约新剧'), 'error');
      return;
    }
    setBusyAction('reserve');
    try {
      const next = !accountReserved;
      const res = await accountLibrary.change({
        kind: 'reservation',
        value: next,
        item: {
          id,
          title: title || '',
          cover: cover || '',
          reservationId: reservedRow?.reservationId || reservationId || id,
          reservationSeries: true,
          online: false,
        },
      });
      if (res?.cancelled) return;
      if (!res?.success) {
        onFeedback?.(res?.error || t('预约操作失败，请重试'), 'error');
        return;
      }
      onFeedback?.(t(next ? '已加入红果账号预约' : '已取消红果账号预约'), 'info');
    } catch (error) {
      onFeedback?.(error?.message || t('预约操作失败，请重试'), 'error');
    } finally {
      setBusyAction('');
    }
  };

  return (
    <div className={`series-quick-actions${className ? ` ${className}` : ''}`}>
      {showLocalFavorite && (
        <button
          type="button"
          className={`btn${sizeClass} ${localFav ? 'btn-primary' : 'btn-outline'}`}
          aria-pressed={localFav}
          onClick={toggleLocalFavorite}
        >
          {t(localFav ? '已收藏' : '收藏')}
        </button>
      )}
      {canFollow && (
        <button
          type="button"
          className={`btn${sizeClass} ${accountFollowed ? 'btn-primary' : 'btn-outline'}`}
          aria-pressed={accountFollowed}
          disabled={busyAction === 'follow'}
          onClick={toggleAccountFollow}
        >
          {busyAction === 'follow' ? t('处理中…') : t(accountFollowed ? '已追更(账号)' : '追更(账号)')}
        </button>
      )}
      {canReserve && (
        <button
          type="button"
          className={`btn${sizeClass} ${accountReserved ? 'btn-primary' : 'btn-outline'}`}
          aria-pressed={accountReserved}
          disabled={busyAction === 'reserve'}
          onClick={toggleAccountReserve}
        >
          {busyAction === 'reserve' ? t('处理中…') : t(accountReserved ? '已预约(账号)' : '预约(账号)')}
        </button>
      )}
    </div>
  );
}
