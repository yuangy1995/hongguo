export const STALL_TIMEOUT_MS = 8000;
export const MAX_STALL_RETRIES = 2;
export const STALL_RECOVERY_CLEAR_SECONDS = 5;

/**
 * 读取视频当前播放位置所覆盖的缓冲区间终点（秒）；
 * 若尚未就绪或无覆盖区间，则取最大已缓冲终点。
 */
export function getBufferedEnd(video, currentTime = 0) {
  const ranges = video?.buffered;
  if (!ranges || typeof ranges.length !== 'number' || ranges.length <= 0) return 0;
  let maxEnd = 0;
  for (let i = 0; i < ranges.length; i += 1) {
    try {
      const start = Number(ranges.start(i));
      const end = Number(ranges.end(i));
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (end > maxEnd) maxEnd = end;
      if (currentTime >= start - 0.5 && currentTime <= end + 0.5) return end;
    } catch {
      return maxEnd;
    }
  }
  return maxEnd;
}

/**
 * 播放器静默停滞检测状态机：
 * 1) 播放中连续 8 秒 currentTime 未推进且 bufferedEnd 不再增长 -> 自动刷新续播（每集最多 2 次）
 * 2) 已请求播放但 8 秒内元数据仍未到达（readyState < 1） -> 自动重试（每集最多 2 次）
 * 3) 若缓冲仍在增长，视为正常慢速加载，不误触发重试。
 */
export function createStallMonitor({
  timeoutMs = STALL_TIMEOUT_MS,
  maxRetries = MAX_STALL_RETRIES,
  clearAfterSeconds = STALL_RECOVERY_CLEAR_SECONDS,
} = {}) {
  let episodeKey = '';
  let retries = 0;
  let exhaustedReported = false;
  let lastTime = 0;
  let lastBufferedEnd = 0;
  let stalledSince = null;
  let recoveredBaselineTime = null;

  function resetEpisode(key = '') {
    episodeKey = String(key || '');
    retries = 0;
    exhaustedReported = false;
    lastTime = 0;
    lastBufferedEnd = 0;
    stalledSince = null;
    recoveredBaselineTime = null;
  }

  function resetClock(time = 0, bufferedEnd = 0) {
    lastTime = time;
    lastBufferedEnd = bufferedEnd;
    stalledSince = null;
  }

  function sample({
    key,
    now,
    readyState,
    paused,
    ended,
    seeking,
    currentTime,
    bufferedEnd,
    waitingForMetadata = false,
  }) {
    const normalizedKey = String(key || '');
    if (normalizedKey !== episodeKey) resetEpisode(normalizedKey);

    const time = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
    const bufEnd = Number.isFinite(bufferedEnd) ? Math.max(0, bufferedEnd) : 0;

    // 正常暂停、播完、拖动中：清空停滞计时
    if (ended || seeking || (paused && !waitingForMetadata)) {
      resetClock(time, bufEnd);
      return { action: 'idle', retries };
    }

    // 情况 1：元数据迟迟未到达
    if (readyState < 1) {
      if (!waitingForMetadata) {
        resetClock(time, bufEnd);
        return { action: 'idle', retries };
      }
      if (stalledSince === null) {
        stalledSince = now;
        lastTime = time;
        lastBufferedEnd = bufEnd;
        return { action: 'waiting-metadata', retries };
      }
      if (bufEnd > lastBufferedEnd + 0.1) {
        lastBufferedEnd = bufEnd;
        stalledSince = now;
        return { action: 'buffering', retries };
      }
      if (now - stalledSince < timeoutMs) return { action: 'waiting-metadata', retries };
      if (retries < maxRetries) {
        retries += 1;
        stalledSince = null;
        recoveredBaselineTime = time;
        return { action: 'retry', reason: 'metadata', attempt: retries, maxRetries, resumeTime: time };
      }
      if (!exhaustedReported) {
        exhaustedReported = true;
        return { action: 'exhausted', reason: 'metadata', retries };
      }
      return { action: 'idle', retries };
    }

    // 情况 2：已就绪但播放停滞（需处于非暂停状态）
    if (paused) {
      resetClock(time, bufEnd);
      return { action: 'idle', retries };
    }

    if (stalledSince === null) {
      lastTime = time;
      lastBufferedEnd = bufEnd;
      stalledSince = now;
      return { action: 'playing', retries };
    }

    // 正常前进超过 0.05s：重置停滞时钟；若距上次恢复已推进足够秒数则重置重试预算
    if (Math.abs(time - lastTime) >= 0.05) {
      lastTime = time;
      lastBufferedEnd = bufEnd;
      stalledSince = now;
      if (recoveredBaselineTime !== null && time - recoveredBaselineTime >= clearAfterSeconds) {
        retries = 0;
        exhaustedReported = false;
        recoveredBaselineTime = null;
      }
      return { action: 'playing', retries };
    }

    // 缓冲末端持续增长：视为慢速网络缓冲，不误触发
    if (bufEnd > lastBufferedEnd + 0.1) {
      lastBufferedEnd = bufEnd;
      lastTime = time;
      stalledSince = now;
      return { action: 'buffering', retries };
    }

    if (now - stalledSince < timeoutMs) return { action: 'stalling', retries };

    if (retries < maxRetries) {
      retries += 1;
      stalledSince = null;
      recoveredBaselineTime = time;
      return { action: 'retry', reason: 'stalled', attempt: retries, maxRetries, resumeTime: time };
    }

    if (!exhaustedReported) {
      exhaustedReported = true;
      return { action: 'exhausted', reason: 'stalled', retries };
    }
    return { action: 'idle', retries };
  }

  return {
    sample,
    resetEpisode,
    resetClock,
    get retries() { return retries; },
  };
}
