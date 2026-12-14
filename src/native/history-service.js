const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const COMPLETED_LOW_INTERVAL = 24 * 60 * 60 * 1000;
const BATCH_BUDGET = 90 * 1000;
const ITEM_TIMEOUT = 10 * 1000;
const GROUP_CONCURRENCY = 2;
const EPISODE_CONCURRENCY = 2;
const SCOPES = new Set(['all', 'latest', 'unfinished', 'skip-completed-low']);

function createHistoryService({
  ipcMain,
  watchHistory,
  store,
  hongguo,
  Notification,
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
    return watchHistory.listHistory(getSeriesRegistry(), store.getPlayback());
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
          if (fresh.episodes.length >= (currentSeries.episodes?.length || 0)) {
            const wasDismissed = currentSeries.dismissed === true;
            const wasForgotten = currentSeries.forgotten === true;
            upsertSeriesRegistry(fresh, { bindPlayback: false });
            if (wasDismissed) {
              Object.assign(getSeriesRegistry().find(item => String(item.series_id) === sid), { dismissed: true, forgotten: wasForgotten });
              saveSeriesRegistry();
            }
          }
          map[sid] = next;
          return true;
        });
        if (!updated) return { status: 'skipped' };
        const settings = getSettings();
        if (newEpisodes && settings.watch_notifications_enabled === true && Notification?.isSupported()) {
          try {
            const title = currentSeries.series_title || fresh.series_title || '短剧';
            const notification = new Notification({
              title: `${title} 有更新`,
              body: `已更新至 ${next.knownTotal} 集，打开观看记录继续看。`,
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

  async function waitForItemCheck(seriesId) {
    while (itemChecks.has(seriesId)) {
      await itemChecks.get(seriesId).catch(() => {});
    }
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
      const end = deadline(BATCH_BUDGET);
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
  ipcMain.handle('get-watch-history', async () => {
    const localRows = rows();
    const account = accountHistory(localRows);
    return { success: true, accountSignedIn: account.accountSignedIn, results: account.results || localRows };
  });
  ipcMain.handle('refresh-watch-history', async (_event, selected) => refresh({ force: true, scope: selected?.scope }));
  ipcMain.handle('check-watch-history-item', async (_event, seriesId) => {
    const sid = String(seriesId || '');
    await waitForItemCheck(sid);
    const allRows = rows();
    const row = allRows.find(item => String(item.series_id) === sid);
    if (!row) return { success: false, error: '未找到这条观看记录，请刷新后重试。' };
    const result = await checkRow(row, deadline(ITEM_TIMEOUT));
    send('watch-history-updated', {});
    return { success: result.status !== 'failed', checked: result.status === 'checked' ? 1 : 0,
      failed: result.status === 'failed' || result.error ? 1 : 0, status: result.status, error: result.error || '' };
  });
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
