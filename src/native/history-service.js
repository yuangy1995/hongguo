const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const COMPLETED_LOW_INTERVAL = 24 * 60 * 60 * 1000;
const BATCH_BUDGET = 90 * 1000;
const ITEM_TIMEOUT = 10 * 1000;
const GROUP_CONCURRENCY = 2;
const EPISODE_CONCURRENCY = 2;
const SCOPES = new Set(['all', 'latest', 'unfinished', 'skip-completed-low']);
const STALE_STORE_LIMIT_RE = /本地记录超过\s*\d+\s*MB\s*上限/;

function isStaleStoreLimitError(message) {
  return typeof message === 'string' && STALE_STORE_LIMIT_RE.test(message);
}

function clearStaleStoreLimitErrors(playbackMap) {
  if (!playbackMap || typeof playbackMap !== 'object') return false;
  let cleaned = false;
  for (const record of Object.values(playbackMap)) {
    if (!record || typeof record !== 'object') continue;
    const staleEpisode = isStaleStoreLimitError(record.lastEpisodeCheckError);
    const staleCheck = isStaleStoreLimitError(record.lastCheckError);
    if (staleEpisode || staleCheck) {
      if (staleEpisode) {
        record.lastEpisodeCheckError = '';
        record.lastCheckedAt = 0;
      }
      if (staleCheck) {
        record.lastCheckError = '';
      }
      cleaned = true;
    }
  }
  return cleaned;
}

function createHistoryService({
  ipcMain,
  watchHistory,
  store,
  hongguo,
  Notification,
  nativeText = zhCN => zhCN,
  getSettings,
  getSeriesRegistry,
  upsertSeriesRegistry,
  saveSeriesRegistry,
  send,
  safeErrorText,
  onNotificationClick,
  accountHistory = () => ({ accountSignedIn: false }),
  hideAccountHistory,
}) {
  let refreshPromise = null;
  const itemChecks = new Map();

  function rows() {
    const playback = store.getPlayback();
    if (clearStaleStoreLimitErrors(playback)) {
      try {
        store.updatePlayback(map => { clearStaleStoreLimitErrors(map); });
      } catch {}
    }
    return watchHistory.listHistory(getSeriesRegistry(), playback);
  }

  function options(value) {
    const raw = typeof value === 'boolean' ? { force: value } : (value && typeof value === 'object' ? value : {});
    return { force: raw.force === true, scope: SCOPES.has(raw.scope) ? raw.scope : 'all' };
  }

  function groups(items) {
    const result = new Map();
    for (const row of items) {
      const key = watchHistory.familyKey(row) || `series:${row.series_id}`;
      if (!result.has(key)) result.set(key, []);
      result.get(key).push(row);
    }
    return [...result.values()];
  }

  function scopeRows(items, scope) {
    if (scope === 'latest') return items.filter(row => row.isLatestSeason);
    if (scope === 'unfinished') return items.filter(row => !row.completed);
    if (scope === 'skip-completed-low') return items.filter(row => !(row.completed && !row.isLatestSeason));
    return items;
  }

  function interval(row) {
    return row.completed && !row.isLatestSeason ? COMPLETED_LOW_INTERVAL : CHECK_INTERVAL;
  }

  function priority(row) {
    if (row.hasUpdates) return 0;
    if (!row.completed) return 1;
    if (row.isLatestSeason) return 2;
    return 3;
  }

  function deadline(ms) { return Date.now() + ms; }

  function timeout(promise, ms, message) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), Math.max(1, ms)); }),
    ]).finally(() => clearTimeout(timer));
  }

  async function runPool(items, concurrency, worker, end = 0) {
    let cursor = 0;
    const width = Math.max(1, Math.min(concurrency, items.length));
    await Promise.all(Array.from({ length: width }, async () => {
      while (cursor < items.length) {
        if (end && Date.now() >= end) return;
        const item = items[cursor++];
        await worker(item);
      }
    }));
  }

  function syncCheckedSeries(series, fresh) {
    const total = fresh.episodes.length;
    const cached = series.episodes?.length || 0;
    try {
      if (series.dismissed || series.forgotten || !cached) {
        // 只补足摘要，不让后台检查恢复已移除或瘦身后的分集。
        const changes = {};
        if (total > (Number(series.total) || 0)) changes.total = total;
        if (!series.series_title && fresh.series_title) changes.series_title = fresh.series_title;
        if (!series.cover && fresh.cover) changes.cover = fresh.cover;
        if (!Object.keys(changes).length) return;
        const registry = getSeriesRegistry();
        const index = registry.indexOf(series);
        if (index < 0) return;
        registry[index] = { ...series, ...changes, updatedAt: Date.now() };
        try { saveSeriesRegistry(); }
        catch (error) { registry[index] = series; throw error; }
      } else if (total > cached) {
        const registry = getSeriesRegistry();
        const index = registry.indexOf(series);
        try { upsertSeriesRegistry(fresh, { bindPlayback: false }); }
        catch (error) {
          if (index >= 0 && registry[index]?.series_id === series.series_id) registry[index] = series;
          throw error;
        }
      }
    } catch (error) {
      console.warn('[History] 同步剧库分集缓存失败:', safeErrorText(error.message));
    }
  }

  async function checkRow(row, runDeadline) {
    const sid = String(row.series_id);
    if (itemChecks.has(sid)) return itemChecks.get(sid);
    const task = (async () => {
      const itemDeadline = Math.min(runDeadline, deadline(ITEM_TIMEOUT));
      try {
        const fresh = await timeout(hongguo.fetchEpisodeList(sid, { force: true, deadline: itemDeadline }),
          Math.max(1, itemDeadline - Date.now()), '分集更新检查超时');
        if (!Array.isArray(fresh?.episodes) || !fresh.episodes.length) throw new Error('来源没有返回分集，请稍后重试');

        let currentSeries, next, newEpisodes = false;
        const updated = store.updatePlayback(map => {
          if (!map[sid]) return false;
          currentSeries = getSeriesRegistry().find(item => String(item.series_id) === sid);
          if (!currentSeries) return false;
          const previousRecord = map[sid];
          next = watchHistory.applyEpisodeUpdate(previousRecord, currentSeries, fresh);
          next.lastSequelCheckError = '';
          next.lastCheckError = '';
          newEpisodes = next.knownTotal > (previousRecord.knownTotal ?? currentSeries.total ?? currentSeries.episodes?.length ?? 0);
          map[sid] = next;
          return true;
        });
        if (!updated) return { status: 'skipped' };
        syncCheckedSeries(currentSeries, fresh);
        const settings = getSettings();
        if (newEpisodes && settings.watch_notifications_enabled === true && Notification?.isSupported()) {
          try {
            const title = currentSeries.series_title || fresh.series_title || nativeText('短剧', 'Phim', 'Drama');
            const notification = new Notification({
              title: nativeText(`${title} 有更新`, `${title} có tập mới`, `${title} has updates`),
              body: nativeText(`已更新至 ${next.knownTotal} 集，打开观看记录继续看。`, `Đã cập nhật đến tập ${next.knownTotal}, mở lịch sử xem để xem tiếp.`, `Now updated to episode ${next.knownTotal}. Open watch history to keep watching.`),
            });
            notification.on('click', onNotificationClick);
            notification.show();
          } catch (error) { console.warn('[History] 系统通知不可用:', error.message); }
        }
        return { status: 'checked', hasUpdates: newEpisodes, error: next.lastEpisodeCheckError || '' };
      } catch (error) {
        const message = safeErrorText(error.message);
        try {
          store.updatePlayback(map => {
            if (!map[sid]) return;
            map[sid] = {
              ...map[sid],
              lastCheckedAt: Date.now(),
              lastEpisodeCheckError: message,
              lastSequelCheckError: '',
              lastCheckError: message,
            };
          });
        } catch {}
        return { status: 'failed', error: error.message };
      }
    })().finally(() => itemChecks.delete(sid));
    itemChecks.set(sid, task);
    return task;
  }

  async function refresh(forceOrOptions = false) {
    const selected = options(forceOrOptions);
    if (refreshPromise) {
      if (!selected.force) return refreshPromise;
      await refreshPromise.catch(() => {});
      return refresh(selected);
    }
    if (!selected.force && getSettings().watch_updates_enabled === false) {
      return { success: true, checked: 0, failed: 0, remaining: 0, disabled: true };
    }
    const task = (async () => {
      const now = Date.now();
      const allRows = rows();
      const scoped = scopeRows(allRows, selected.scope);
      const eligible = scoped.filter(item => selected.force || now - item.lastCheckedAt >= interval(item));
      const grouped = groups(eligible).sort((a, b) => {
        const value = items => Math.min(...items.map(priority));
        return value(a) - value(b) || Math.max(...b.map(row => row.updatedAt)) - Math.max(...a.map(row => row.updatedAt));
      });
      // A manual run must finish: a budgeted retry would restart from the same head. Items keep their own timeout.
      const end = selected.force ? Infinity : deadline(BATCH_BUDGET);
      const processed = new Set();
      let checked = 0, failed = 0, skipped = 0;
      send('watch-history-progress', { phase: 'start', total: eligible.length, checked, failed, current: '', remaining: eligible.length });
      await runPool(grouped, GROUP_CONCURRENCY, async group => {
        if (Date.now() >= end) return;
        await runPool(group, EPISODE_CONCURRENCY, async row => {
          const result = await checkRow(row, end);
          processed.add(String(row.series_id));
          if (result.status === 'checked') { checked++; if (result.error) failed++; }
          else if (result.status === 'failed') failed++;
          else skipped++;
          const remaining = eligible.filter(item => !processed.has(String(item.series_id))).length;
          send('watch-history-progress', { phase: 'running', total: eligible.length, checked, failed, skipped, current: row.series_title, remaining });
        }, end);
      }, end);
      const remaining = eligible.filter(item => !processed.has(String(item.series_id))).length;
      send('watch-history-progress', { phase: 'done', total: eligible.length, checked, failed, skipped, current: '', remaining });
      send('watch-history-updated', {});
      return { success: true, checked, failed, skipped, remaining, total: eligible.length, scope: selected.scope };
    })().catch(error => ({ success: false, error: error.message })).finally(() => {
      if (refreshPromise === task) refreshPromise = null;
    });
    refreshPromise = task;
    return task;
  }

  ipcMain.handle('remove-watch-history', async (_event, seriesId) => {
    try {
      store.updatePlayback(map => {
        const sid = String(seriesId);
        const hidden = hideAccountHistory?.(sid, map[sid]);
        if (hidden) map[sid] = hidden;
        else delete map[sid];
      });
      send('watch-history-updated', { removedSeriesId: String(seriesId) });
      return { success: true };
    } catch (error) { return { success: false, error: error.message }; }
  });
  ipcMain.handle('clear-watch-history', async () => {
    try {
      const localRows = rows();
      const account = accountHistory(localRows);
      const visible = account.results || localRows;
      let count = 0;
      store.updatePlayback(map => {
        const ids = new Set([...Object.keys(map), ...visible.map(row => String(row.series_id))]);
        for (const sid of ids) {
          const hidden = hideAccountHistory?.(sid, map[sid]);
          if (hidden) {
            if (!map[sid] || JSON.stringify(map[sid]) !== JSON.stringify(hidden)) count++;
            map[sid] = hidden;
          } else if (sid in map) {
            delete map[sid];
            count++;
          }
        }
      });
      send('watch-history-updated', { clearedAll: true });
      return { success: true, count };
    } catch (error) { return { success: false, error: error.message }; }
  });
  ipcMain.handle('get-watch-history', async () => {
    const localRows = rows();
    const account = accountHistory(localRows);
    return { success: true, accountSignedIn: account.accountSignedIn, results: account.results || localRows };
  });
  ipcMain.handle('refresh-watch-history', async (_event, selected) => refresh({ force: true, scope: selected?.scope }));
  ipcMain.handle('acknowledge-watch-updates', async (_event, seriesId, snapshot) => {
    try {
      const sid = String(seriesId);
      store.updatePlayback(map => {
        if (!map[sid]) return;
        map[sid] = watchHistory.acknowledge(map[sid], snapshot);
      });
      send('watch-history-updated', {});
      return { success: true };
    } catch (error) { return { success: false, error: error.message }; }
  });

  return { rows, refresh };
}

module.exports = { createHistoryService };
