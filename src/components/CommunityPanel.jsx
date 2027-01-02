import * as i18n from '../i18n';
import React, { useEffect, useId, useRef, useState } from 'react';
import { readLocalLibrary, saveLocalSeries, subscribeLocalLibrary, publicDateKey } from '../localLibrary';
import './CommunityPanel.css';

const { t, useLanguage, getLanguage } = i18n;
const tc = value => (typeof i18n.tc === 'function' ? i18n.tc(value) : value);

const count = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value.toLocaleString(getLanguage()) : '暂无数据';
const reviewDate = value => {
  if (!value) return '';
  const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(getLanguage(), { timeZone: 'Asia/Shanghai' });
};

export default function CommunityPanel({ seriesId, episodeId, title, cover, accountLibrary, active = true }) {
  useLanguage();
  const id = String(seriesId || '');
  const panelId = useId();
  const [openedSeries, setOpenedSeries] = useState('');
  const opened = !!id && openedSeries === id;
  const [scope, setScope] = useState('series');
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [commentText, setCommentText] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);
  const [replyTarget, setReplyTarget] = useState(null);
  const [replyText, setReplyText] = useState('');
  const [localComments, setLocalComments] = useState([]);
  const [likedCommentIds, setLikedCommentIds] = useState(() => new Set());
  const [deletedCommentIds, setDeletedCommentIds] = useState(() => new Set());
  const [creatorModal, setCreatorModal] = useState(null);
  const contextRef = useRef({ id: '', episodeId: '' });
  const [toast, setToast] = useState(null);
  const showToast = (msg, type = 'success') => setToast(msg ? { text: msg, type, seq: Date.now() } : null);
  useEffect(() => {
    if (!toast || typeof setTimeout !== 'function') return undefined;
    const timer = setTimeout(() => setToast(null), toast.type === 'error' ? 4200 : 2800);
    return () => clearTimeout(timer);
  }, [toast]);
  const [library, setLibrary] = useState(readLocalLibrary);
  const requestKey = `${id}:${episodeId || ''}:${retry}`;
  const detail = result?.key === requestKey ? result.data : null;
  const favorite = library.items.some(item => item.id === id && item.favorite);
  const currentEpisodeId = String(episodeId || '');
  contextRef.current = { id, episodeId: currentEpisodeId };
  const signedIn = accountLibrary?.signedIn === true;
  const ready = accountLibrary?.ready !== false;
  const cloudFavorites = accountLibrary?.lists.favorite;
  const cloudLikes = accountLibrary?.lists.like;
  const cloudFavorite = cloudFavorites?.items.some(item => item.id === id) || false;
  const episodeLiked = cloudLikes?.items.some(item => item.id === id && item.episodeId === currentEpisodeId) || false;
  const watch = accountLibrary?.watch;
  const sessionId = accountLibrary?.sessionId;
  const hasSeries = !!id;

  useEffect(() => subscribeLocalLibrary(setLibrary), []);
  useEffect(() => {
    if (!watch || !sessionId || !active || !hasSeries) return;
    const stopFavorites = watch('favorite');
    const stopLikes = watch('like');
    return () => { stopFavorites(); stopLikes(); };
  }, [watch, sessionId, active, hasSeries]);
  useEffect(() => {
    setScope('series');
    setCommentText('');
    setLocalComments([]);
    setLikedCommentIds(new Set());
    setDeletedCommentIds(new Set());
    setReplyTarget(null);
    setReplyText('');
    setCreatorModal(null);
  }, [id]);
  useEffect(() => { setReplyTarget(null); setReplyText(''); }, [currentEpisodeId]);
  useEffect(() => {
    if (!creatorModal) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setCreatorModal(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [creatorModal]);
  useEffect(() => {
    if (!opened) return undefined;
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        if (!window.electronAPI?.getPublicDetails) throw new Error('当前环境暂不支持读取公开剧评');
        const data = await window.electronAPI.getPublicDetails(id, episodeId || undefined);
        if (!data?.success) throw new Error(data?.error || '公开剧评暂时无法加载');
        if (cancelled) return;
        setResult({ key: requestKey, data });
        setLibrary(saveLocalSeries({ id, title, cover, published_at: data.published_at }));
      } catch (failure) {
        if (!cancelled) setError(failure.message || '公开剧评暂时无法加载');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [opened, id, episodeId, title, cover, requestKey]);

  if (!id) return null;
  const episodeScope = scope === 'episode' && !!episodeId;
  const reviews = episodeScope ? detail?.episode_reviews : detail?.reviews;
  const rawItems = Array.isArray(reviews?.items) ? reviews.items.filter(item => item && typeof item.content === 'string') : [];
  const items = [...localComments.filter(item => (
    episodeScope
      ? item.scope === 'episode' && item.episodeId === currentEpisodeId
      : item.scope === 'series'
  )), ...rawItems].filter(item => {
    const cid = String(item.comment_id || item.id || '');
    return !cid || !deletedCommentIds.has(cid);
  });
  const publishedDate = publicDateKey(detail?.published_at);
  const emptyText = episodeScope
    ? reviews ? '本次未返回公开评论。' : '当前来源暂未提供单集评论。'
    : reviews ? '本次未返回公开评论。' : '当前来源暂未提供整剧剧评。';
  const partialText = reviews?.total != null && reviews.total > items.length
    ? `本次展示 ${items.length} 条公开评论，公开总数 ${count(reviews.total)}；更多评论可在红果 App 查看。`
    : `本次展示 ${items.length} 条公开评论；更多评论可在红果 App 查看。`;

  const updateCloud = async (kind, value, move = false) => {
    const result = await accountLibrary.change({ kind, value, move, item: { id, title, cover, episodeId: currentEpisodeId } });
    if (!result.cancelled && !result.success) showToast(result.error, 'error');
  };

  const submitComment = async event => {
    event?.preventDefault?.();
    const content = commentText.trim();
    if (!content || commentBusy || !window.electronAPI?.publishAccountInteraction) return;
    const reqSeriesId = id;
    const reqEpisodeId = currentEpisodeId;
    const reqScope = episodeScope ? 'episode' : 'series';
    setCommentBusy(true);
    try {
      const res = await window.electronAPI.publishAccountInteraction({
        kind: 'comments',
        seriesId: reqSeriesId,
        videoId: reqEpisodeId || reqSeriesId,
        text: content,
      });
      if (contextRef.current.id !== reqSeriesId) return;
      if (!res?.success) throw new Error(res?.error || '发表评论失败，请先登录红果账号');
      setLocalComments(prev => [{
        localKey: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        comment_id: res.commentId || '',
        kind: 'comments',
        author: t('我'),
        content,
        created_at: Date.now(),
        likes: 0,
        mine: true,
        scope: reqScope,
        episodeId: reqEpisodeId,
      }, ...prev]);
      setCommentText('');
      showToast('评论已发送', 'success');
    } catch (failure) {
      if (contextRef.current.id === reqSeriesId) showToast(failure.message || '发表评论失败，请先登录红果账号', 'error');
    } finally {
      setCommentBusy(false);
    }
  };

  const submitReply = async event => {
    event?.preventDefault?.();
    const content = replyText.trim();
    if (!content || !replyTarget?.commentId || commentBusy || !window.electronAPI?.publishAccountInteraction) return;
    const reqSeriesId = id;
    const reqEpisodeId = currentEpisodeId;
    const reqScope = episodeScope ? 'episode' : 'series';
    const targetCommentId = replyTarget.commentId;
    const targetAuthor = replyTarget.author;
    setCommentBusy(true);
    try {
      const res = await window.electronAPI.publishAccountInteraction({
        kind: 'replies',
        seriesId: reqSeriesId,
        videoId: reqEpisodeId || reqSeriesId,
        replyTarget: { commentId: targetCommentId },
        text: content,
      });
      if (contextRef.current.id !== reqSeriesId) return;
      if (!res?.success) throw new Error(res?.error || '回复失败，请先登录红果账号');
      setLocalComments(prev => [{
        localKey: `local-reply-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        comment_id: res.commentId || '',
        kind: 'replies',
        author: t('我'),
        content: `@${targetAuthor} ${content}`,
        created_at: Date.now(),
        likes: 0,
        mine: true,
        scope: reqScope,
        episodeId: reqEpisodeId,
      }, ...prev]);
      setReplyTarget(null);
      setReplyText('');
      showToast('回复已发送', 'success');
    } catch (failure) {
      if (contextRef.current.id === reqSeriesId) showToast(failure.message || '回复失败，请先登录红果账号', 'error');
    } finally {
      setCommentBusy(false);
    }
  };

  const toggleCommentLike = async review => {
    const cid = String(review.comment_id || review.id || '');
    if (!cid || !window.electronAPI?.likeAccountInteraction) return;
    const reqSeriesId = id;
    const nextLiked = !likedCommentIds.has(cid);
    try {
      const res = await window.electronAPI.likeAccountInteraction({ commentId: cid, liked: nextLiked });
      if (contextRef.current.id !== reqSeriesId) return;
      if (!res?.success) throw new Error(res?.error || '操作失败，请先登录红果账号');
      setLikedCommentIds(prev => {
        const next = new Set(prev);
        if (nextLiked) next.add(cid); else next.delete(cid);
        return next;
      });
    } catch (failure) {
      if (contextRef.current.id === reqSeriesId) showToast(failure.message || '操作失败，请先登录红果账号', 'error');
    }
  };

  const deleteOwnComment = async review => {
    const cid = String(review.comment_id || review.id || '');
    if (!cid || !window.electronAPI?.deleteAccountInteraction) return;
    if (window.confirm && !window.confirm(t('确定删除这条评论吗？'))) return;
    const reqSeriesId = id;
    try {
      const res = await window.electronAPI.deleteAccountInteraction({
        commentId: cid,
        kind: review.kind === 'replies' ? 'replies' : 'comments',
      });
      if (contextRef.current.id !== reqSeriesId) return;
      if (!res?.success) throw new Error(res?.error || '删除评论失败');
      setDeletedCommentIds(prev => new Set(prev).add(cid));
      showToast('评论已删除', 'info');
    } catch (failure) {
      if (contextRef.current.id === reqSeriesId) showToast(failure.message || '删除评论失败', 'error');
    }
  };

  const openCreatorProfile = async (userId, name) => {
    if (!userId || !window.electronAPI?.getCreatorProfile) return;
    setCreatorModal({ userId: String(userId), name: name || t('红果作者'), loading: true, profile: null, works: [], followBusy: false, error: '' });
    try {
      const [profRes, worksRes] = await Promise.all([
        window.electronAPI.getCreatorProfile(String(userId)),
        window.electronAPI.getCreatorWorks?.(String(userId), '').catch(() => null),
      ]);
      if (!profRes?.success) throw new Error(profRes?.error || '作者主页读取失败');
      setCreatorModal(prev => (prev && prev.userId === String(userId) ? {
        ...prev,
        loading: false,
        profile: profRes.creator || null,
        works: Array.isArray(worksRes?.items) ? worksRes.items : [],
      } : prev));
    } catch (failure) {
      setCreatorModal(prev => (prev && prev.userId === String(userId) ? {
        ...prev,
        loading: false,
        error: failure.message || '作者主页读取失败',
      } : prev));
    }
  };

  const toggleFollowCreator = async () => {
    if (!creatorModal?.profile || creatorModal.followBusy || !window.electronAPI?.setFollowCreator) return;
    const targetUserId = creatorModal.userId;
    const nextFollow = !creatorModal.profile.following;
    setCreatorModal(prev => (prev && prev.userId === targetUserId ? { ...prev, followBusy: true, error: '' } : prev));
    try {
      const res = await window.electronAPI.setFollowCreator({ userId: targetUserId, following: nextFollow });
      if (!res?.success) throw new Error(res?.error || '关注操作失败，请先登录红果账号');
      setCreatorModal(prev => (prev && prev.userId === targetUserId && prev.profile ? {
        ...prev,
        followBusy: false,
        profile: { ...prev.profile, following: nextFollow },
      } : prev));
    } catch (failure) {
      setCreatorModal(prev => (prev && prev.userId === targetUserId ? {
        ...prev,
        followBusy: false,
        error: failure.message || '关注操作失败',
      } : prev));
    }
  };

  return <section className="community-panel" aria-label={t("剧评与收藏")}>
    <div className="community-heading">
      <div className="community-heading-top">
        <div><h3>{t("剧评与收藏")}</h3></div>
        <button type="button" className="btn btn-outline community-share-btn" onClick={async () => {
          try {
            let shareUrl = `https://hongguoduanju.com/detail?series_id=${encodeURIComponent(id)}`;
            if (/^\d{6,30}$/.test(String(id)) && window.electronAPI?.generateShareLink) {
              const res = await window.electronAPI.generateShareLink({
                seriesId: id,
                seriesTitle: title || '',
              }).catch(() => null);
              if (res?.success && res.url) shareUrl = res.url;
            }
            await navigator.clipboard.writeText(shareUrl);
            showToast('官方分享链接已复制', 'success');
          } catch { showToast('复制失败，请重试', 'error'); }
        }}>{t("复制分享链接")}</button>
      </div>
      <div className="community-actions">
        {signedIn ? <>
          <button type="button" className={`btn ${cloudFavorite ? 'community-favorited' : 'btn-outline'}`}
            aria-pressed={cloudFavorite} disabled={!title || !cloudFavorites?.loaded || cloudFavorites.busy}
            onClick={() => updateCloud('favorite', !cloudFavorite)}>{t(cloudFavorite ? '已收藏到云端' : '收藏到云端')}</button>
          {favorite && <><span className="community-local-label">{t('本机收藏')}</span>
            <button type="button" className="btn btn-outline" disabled={cloudFavorites?.busy}
              onClick={() => updateCloud('favorite', true, true)}>{t('移到账号收藏')}</button></>}
        </> : <button type="button" className={`btn ${favorite ? 'community-favorited' : 'btn-outline'}`} aria-pressed={favorite} disabled={!ready || !title} onClick={() => {
          const next = !favorite;
          const updated = saveLocalSeries({ id, title, cover, favorite: next });
          setLibrary(updated);
          if (!updated.error) showToast(next ? '已收藏到本机' : '已取消本机收藏', next ? 'success' : 'info');
        }}>{t(favorite ? '已收藏到本机' : '收藏到本机')}</button>}
        <button type="button" className={`btn community-episode-like ${episodeLiked ? 'community-favorited' : 'btn-outline'}`}
          aria-pressed={episodeLiked} disabled={!signedIn || !currentEpisodeId || !cloudLikes?.loaded || cloudLikes.busy}
          onClick={() => updateCloud('like', !episodeLiked)}>
          <span className="community-heart" aria-hidden="true">{episodeLiked ? '♥' : '♡'}</span>
          {t(signedIn ? (episodeLiked ? '取消本集点赞' : '点赞本集') : '登录后可点赞')}
        </button>
        <button type="button" className="btn btn-outline" aria-expanded={opened && !episodeScope} aria-controls={panelId} onClick={() => {
          if (opened && !episodeScope) setOpenedSeries('');
          else { setScope('series'); setOpenedSeries(id); }
        }}>{t(opened && !episodeScope ? '收起剧评' : '查看公开剧评')}</button>
        {episodeId && <button type="button" className="btn btn-outline community-episode-button" aria-expanded={opened && episodeScope} aria-controls={panelId} onClick={() => {
          if (opened && episodeScope) setOpenedSeries('');
          else { setScope('episode'); setOpenedSeries(id); }
        }}>{t(opened && episodeScope ? '收起当前集评论' : '当前集评论')}</button>}
      </div>
    </div>
    {library.error && <p className="community-error" role="alert">{t(library.error)}</p>}
    {accountLibrary?.statusError && <p className="community-error" role="alert">{t(accountLibrary.statusError)}</p>}
    {signedIn && (cloudFavorites?.error || cloudLikes?.error) && <div className="community-error" role="alert">
      <p>{t(cloudFavorites?.error || cloudLikes?.error)}</p><button type="button" className="btn btn-sm" onClick={() => {
        if (cloudFavorites?.error) void accountLibrary.refresh('favorite');
        if (cloudLikes?.error) void accountLibrary.refresh('like');
      }}>{t('刷新云端')}</button>
    </div>}
    {toast && <div className={`dm-toast dm-toast-${toast.type}`} role={toast.type === 'error' ? 'alert' : 'status'} onClick={() => showToast('')}>{t(toast.text)}</div>}
    {opened && <div id={panelId} className="community-content" aria-busy={loading}>
      {loading && <p className="community-status" role="status">{t("正在读取公开评分与评论…")}</p>}
      {!loading && error && <div className="community-error" role="alert"><p>{t(error)}</p><button type="button" className="btn btn-sm" onClick={() => setRetry(value => value + 1)}>{t("重试")}</button></div>}
      {!loading && !error && detail && <>
        <dl className="community-metrics">
          <div><dt>{t("公开评分")}</dt><dd>{t(count(detail.rating))}</dd></div>
          <div><dt>{t("评分人数")}</dt><dd>{t(count(detail.rating_count))}</dd></div>
          <div><dt>{t("公开点赞")}</dt><dd>{t(count(detail.like_count))}</dd></div>
          <div><dt>{t("公开收藏")}</dt><dd>{t(count(detail.favorite_count))}</dd></div>
        </dl>
        {publishedDate && <p className="community-date">{t("首次公开：")}{t(publishedDate)}{t("（北京时间）")}</p>}
        <div className="community-review-heading">
          <div className="community-switch" role="group" aria-label={t("评论范围")}>
            <button type="button" aria-pressed={!episodeScope} onClick={() => setScope('series')}>{t("整剧剧评")}</button>
            <button type="button" aria-pressed={episodeScope} disabled={!episodeId} onClick={() => setScope('episode')}>{t("当前集评论")}</button>
          </div>
          <span>{t(reviews?.total != null ? `公开总数 ${count(reviews.total)} · ` : '')}{t("本次返回 ")}{t(items.length)}{t(" 条")}</span>
        </div>
        {signedIn && window.electronAPI?.publishAccountInteraction && <form className="community-composer" onSubmit={submitComment}>
          <input className="input-field" type="text" maxLength={500} value={commentText} disabled={commentBusy}
            placeholder={t(episodeScope ? '发表当前集评论…' : '发表整剧剧评…')}
            onChange={event => setCommentText(event.target.value)} />
          <button className="btn btn-primary btn-sm" type="submit" disabled={commentBusy || !commentText.trim()}>
            {t(commentBusy ? '发送中…' : '发表评论')}
          </button>
        </form>}
        {items.length ? <ul className="community-reviews">{items.map((review, index) => {
          const cid = String(review.comment_id || review.id || '');
          const authorId = String(review.user_id || review.author_id || '');
          const authorName = typeof review.author === 'string' && review.author.trim() ? review.author : t('公开用户');
          const isLiked = cid && likedCommentIds.has(cid);
          const likesCount = (Number.isFinite(review.likes) ? review.likes : 0) + (isLiked ? 1 : 0);
          return <li key={`${review.localKey || cid || review.created_at || ''}:${index}`}>
            <div className="community-review-meta">
              {authorId && window.electronAPI?.getCreatorProfile
                ? <button type="button" className="community-author-link" onClick={() => void openCreatorProfile(authorId, authorName)}>{authorName}</button>
                : <strong>{authorName}</strong>}
              <span>{t(reviewDate(review.created_at))}</span>
            </div>
            <p>{tc(review.content)}</p>
            <div className="community-review-foot">
              {review.rating != null && <span>{t("评分 ")}{t(count(review.rating))}</span>}
              {review.likes != null && <span>{t("公开点赞 ")}{t(count(likesCount))}</span>}
              {cid && signedIn && window.electronAPI?.likeAccountInteraction && <button type="button" className="community-inline-btn" onClick={() => void toggleCommentLike(review)}>
                {isLiked ? '♥ ' : '♡ '}{t(isLiked ? '已赞' : '点赞')}
              </button>}
              {cid && signedIn && window.electronAPI?.publishAccountInteraction && <button type="button" className="community-inline-btn"
                onClick={() => { setReplyTarget({ commentId: cid, author: authorName }); setReplyText(''); }}>{t("回复")}</button>}
              {cid && review.mine && window.electronAPI?.deleteAccountInteraction && <button type="button" className="community-inline-btn is-danger"
                onClick={() => void deleteOwnComment(review)}>{t("删除")}</button>}
            </div>
            {replyTarget?.commentId === cid && <form className="community-reply-form" onSubmit={submitReply}>
              <input className="input-field" type="text" maxLength={500} value={replyText} disabled={commentBusy}
                placeholder={t('回复 @{0}…', [replyTarget.author])} onChange={event => setReplyText(event.target.value)} />
              <button className="btn btn-primary btn-sm" type="submit" disabled={commentBusy || !replyText.trim()}>{t("发送回复")}</button>
              <button className="btn btn-outline btn-sm" type="button" onClick={() => setReplyTarget(null)}>{t("取消")}</button>
            </form>}
          </li>;
        })}</ul> : <p className="community-status">{t(emptyText)}</p>}
        {items.length > 0 && <p className="community-note">{t(partialText)}</p>}
      </>}
    </div>}
    {creatorModal && <div className="community-creator-mask" onClick={() => setCreatorModal(null)}>
      <div className="community-creator-modal" role="dialog" aria-modal="true" aria-label={t("作者主页")} onClick={event => event.stopPropagation()}>
        <div className="community-creator-head">
          <div>
            <strong>{creatorModal.profile?.name || creatorModal.name}</strong>
            {creatorModal.profile?.bio && <p>{tc(creatorModal.profile.bio)}</p>}
          </div>
          <div className="community-creator-actions">
            {creatorModal.profile && window.electronAPI?.setFollowCreator && (
              <button type="button" className={`btn btn-sm ${creatorModal.profile.following ? 'btn-outline' : 'btn-primary'}`}
                disabled={creatorModal.followBusy} onClick={() => void toggleFollowCreator()}>
                {t(creatorModal.profile.following ? '已关注' : '关注')}
              </button>
            )}
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setCreatorModal(null)}>{t("关闭")}</button>
          </div>
        </div>
        {creatorModal.loading && <p className="community-status" role="status">{t("正在读取作者信息…")}</p>}
        {creatorModal.error && <p className="community-error" role="alert">{t(creatorModal.error)}</p>}
        {creatorModal.profile && <div className="community-creator-stats">
          <span>{t("粉丝：{0}", [count(creatorModal.profile.followersCount)])}</span>
          <span>{t("关注：{0}", [count(creatorModal.profile.followingCount)])}</span>
          <span>{t("获赞：{0}", [count(creatorModal.profile.likesCount)])}</span>
        </div>}
        {creatorModal.works.length > 0 && <div className="community-creator-works">
          <h4>{t("相关作品")}</h4>
          <ul>{creatorModal.works.map(work => <li key={work.series_id}>
            <span>{tc(work.series_title)}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={async () => {
              setCreatorModal(null);
              try {
                let res = await window.electronAPI.playSeries?.({ seriesId: work.series_id, resume: true });
                if (!res?.success && res?.code === 'SERIES_NOT_FOUND' && window.electronAPI.searchResolve) {
                  const resolved = await window.electronAPI.searchResolve(work.series_id);
                  if (resolved?.success) res = await window.electronAPI.playSeries?.({ seriesId: work.series_id, resume: true });
                }
                if (!res?.success) showToast(res?.error || '打开短剧失败，请重试', 'error');
              } catch (failure) { showToast(failure.message || '打开短剧失败，请重试', 'error'); }
            }}>{t("播放")}</button>
          </li>)}</ul>
        </div>}
      </div>
    </div>}
  </section>;
}
