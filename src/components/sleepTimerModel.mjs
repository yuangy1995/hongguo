export const SLEEP_TIMER_OPTIONS = Object.freeze([
  { id: 'off', label: '关闭', kind: 'off', value: 0 },
  { id: 'episode-1', label: '播完本集', kind: 'episodes', value: 1 },
  { id: 'episode-3', label: '播完 3 集', kind: 'episodes', value: 3 },
  { id: 'episode-5', label: '播完 5 集', kind: 'episodes', value: 5 },
  { id: 'minutes-15', label: '15 分钟后', kind: 'minutes', value: 15 },
  { id: 'minutes-30', label: '30 分钟后', kind: 'minutes', value: 30 },
  { id: 'minutes-60', label: '60 分钟后', kind: 'minutes', value: 60 },
]);

export const IDLE_SLEEP_TIMER = Object.freeze({
  mode: 'off',
  kind: 'off',
  remainingEpisodes: 0,
  endAt: 0,
});

export function createSleepTimerState(mode, now = Date.now()) {
  const option = SLEEP_TIMER_OPTIONS.find(item => item.id === mode);
  if (!option || option.kind === 'off') return IDLE_SLEEP_TIMER;
  if (option.kind === 'episodes') {
    return { mode: option.id, kind: 'episodes', remainingEpisodes: option.value, endAt: 0 };
  }
  return { mode: option.id, kind: 'minutes', remainingEpisodes: 0, endAt: now + option.value * 60 * 1000 };
}

/**
 * 剧集播完时扣减按集定时计数。返回 { shouldStop, nextState }。
 */
export function consumeSleepTimerEpisode(state) {
  if (!state || state.kind !== 'episodes' || state.remainingEpisodes <= 0) {
    return { shouldStop: false, nextState: state || IDLE_SLEEP_TIMER };
  }
  const nextRemaining = state.remainingEpisodes - 1;
  if (nextRemaining <= 0) return { shouldStop: true, nextState: IDLE_SLEEP_TIMER };
  return { shouldStop: false, nextState: { ...state, remainingEpisodes: nextRemaining } };
}

export function formatSleepTimerRemaining(state, now = Date.now()) {
  if (!state || state.kind === 'off') return '';
  if (state.kind === 'episodes') return `余 ${state.remainingEpisodes} 集`;
  const remainingSec = Math.max(0, Math.ceil((state.endAt - now) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * 根据官方系列剧结果寻找当前季之后的下一季（优先可播放，若下一季待上线也返回以便提示）。
 */
export function findNextSeasonCandidate(seasons, currentSeriesId) {
  if (!Array.isArray(seasons) || !seasons.length) return null;
  const sid = String(currentSeriesId || '');
  const current = seasons.find(item => String(item?.series_id) === sid);
  const currentSeason = Number(current?.season);
  if (!Number.isSafeInteger(currentSeason) || currentSeason < 1) return null;
  const higher = seasons
    .filter(item => item && String(item.series_id) !== sid && Number.isSafeInteger(Number(item.season)) && Number(item.season) > currentSeason)
    .sort((a, b) => Number(a.season) - Number(b.season));
  if (!higher.length) return null;
  const playable = higher.find(item => item.playable === true);
  return playable || higher[0];
}
