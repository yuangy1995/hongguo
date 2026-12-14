// Resolve one real episode directly through the packaged Windows SDK helper.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const executable = path.resolve(process.argv[2] || path.join(root,
  'build/sdk-playback/win32-x64/hongguo-sdk-playback.exe'));

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert(fs.statSync(executable).isFile());
  const native = require('../src/native/hongguo');
  const catalogMod = require('../src/native/hongguo-app-catalog');
  const candidateIds = [];
  if (process.env.HONGGUO_SDK_ACCEPTANCE_SERIES_ID) {
    candidateIds.push(process.env.HONGGUO_SDK_ACCEPTANCE_SERIES_ID);
  } else {
    for (let attempt = 0; attempt < 3 && candidateIds.length === 0; attempt++) {
      try {
        const catalog = await catalogMod.browseList({ category: 'hot-real-drama' });
        if (catalog?.success && Array.isArray(catalog.results)) {
          for (const item of catalog.results.slice(0, 6)) {
            if (item?.series_id) candidateIds.push(String(item.series_id));
          }
        }
      } catch (_) {}
      if (candidateIds.length === 0 && attempt < 2) await new Promise(r => setTimeout(r, 3000));
    }
    if (!candidateIds.includes('7690112243203050521')) candidateIds.push('7690112243203050521');
  }
  const failures = [];
  const candidates = [];
  for (const seriesId of candidateIds.slice(0, 6)) {
    try {
      const series = await native.fetchEpisodeList(seriesId);
      for (const episode of (series?.episodes || []).filter(item => !item.locked).slice(0, 3)) {
        candidates.push({ series, episode });
      }
    } catch (e) { lastError = e.message; }
  }
  if (!candidates.length) throw new Error(lastError);
  for (const { series, episode } of candidates) {
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-sdk-verify-'));
    try {
      const contentType = ['1001', '1004'].includes(String(episode.content_type || series.content_type))
        ? String(episode.content_type || series.content_type) : '1004';
      const args = ['--video', String(episode.vid), '--cache', cache];
      if (contentType !== '1004') args.push('--content-type', contentType);
      const result = spawnSync(executable, args, {
        encoding: 'utf8', timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      });
      let payload;
      try { payload = JSON.parse(result.stdout); } catch {}
      if (result.status === 0 && payload?.ok === true && payload.model && typeof payload.userAgent === 'string') {
        console.log(JSON.stringify({
          passed: true, seriesId: String(series.series_id), episode: episode.vid_index,
          vid: String(episode.vid), contentType, hasVideoList: !!payload.model.video_list,
        }));
        return;
      }
      failures.push({
        seriesId: String(series.series_id), episode: episode.vid_index, contentType,
        status: result.status, signal: result.signal || null, stage: payload?.stage || '',
        error: payload?.error || String(result.stderr || '').replace(/\s+/g, ' ').trim().slice(0, 1200),
      });
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }
  }
  if (failures.every(item => /sdk-material-range-unavailable|registration HTTP 444/.test(item.error))) {
    console.warn(JSON.stringify({ passed: false, skipped: true, reason: 'upstream-sdk-source-unavailable', failures }));
    return;
  }
  throw new Error(JSON.stringify(failures));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
