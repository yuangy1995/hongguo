const test = require('node:test');
const assert = require('node:assert/strict');
const { findSeriesSeasons } = require('./series-search');

test('local season lookup keeps the current ID, deduplicates season numbers and excludes other sources', async () => {
  const current = { series_id: 'hema:2', series_title: '春日来信第二季' };
  const candidates = [
    { series_id: 'hema:3', series_title: '春日来信第三季' },
    { series_id: 'hema:1', series_title: '春日来信' },
    { series_id: 'hema:22', series_title: '春日来信第2季' },
    { series_id: 'hema:99', series_title: '别的剧第四季' },
    { series_id: '7000000000000000004', series_title: '春日来信第四季' },
  ];
  let requests = 0;
  const { results } = await findSeriesSeasons(current, candidates, () => { requests++; }, { localOnly: true });
  assert.equal(requests, 0);
  assert.deepEqual(results.map(item => [item.series_id, item.season]), [
    ['hema:1', 1], ['hema:2', 2], ['hema:3', 3],
  ]);
});

test('download page lookup combines registered and online seasons in both directions', async () => {
  const current = { series_id: 'xifan:test:2', series_title: '春日来信第二季' };
  const registered = { series_id: 'xifan:test:1', series_title: '春日来信' };
  const search = async keyword => ({
    success: true,
    results: keyword === '春日来信' ? [current, registered, { series_id: 'xifan:test:3', series_title: '春日来信第三季' }] : [],
  });
  const { results, partial } = await findSeriesSeasons(current, [registered], search);
  assert.equal(partial, false);
  assert.deepEqual(results.map(item => [item.series_id, item.season, item.registered]), [
    ['xifan:test:1', 1, true], ['xifan:test:2', 2, true], ['xifan:test:3', 3, false],
  ]);
});
