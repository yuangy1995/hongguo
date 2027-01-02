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

test('searchSeries does not mark explicit season query matched when expansion omits target season, and attaches upcoming supplement to family (#315)', async () => {
  const { searchSeries } = require('./series-search');
  const queried = [];
  const search = async kw => {
    queried.push(kw);
    return {
      success: true,
      results: [
        { series_id: '7691938290202577944', series_title: '公路求生榜一第一季', episode_count: 132 },
      ],
    };
  };
  const expandSeasons = async () => ({
    success: true,
    results: [
      { series_id: '7700477891418524696', series_title: '公路求生榜一第二季', episode_count: 172 },
      { series_id: '7717682679008742424', series_title: '公路求生榜一第四季', episode_count: 191 },
    ],
  });
  const supplementUpcoming = async () => ([
    { series_id: '7718788359488818238', series_title: '公路求生榜一第五季', episode_count: 0, upcoming: true, preview_badge: '预告' },
  ]);

  const res = await searchSeries('公路求生榜一第五季', search, [], { expandSeasons, supplementUpcoming });
  assert.equal(res.success, true);
  assert.ok(queried.includes('公路求生榜一'), 'missing explicit target season should still trigger base fallback query');
  const s5 = res.results.find(item => item.series_id === '7718788359488818238');
  assert.ok(s5, 'upcoming 5th season from supplement must appear in results');
  assert.equal(s5.upcoming, true);
  assert.equal(s5.same_series, true);
  assert.equal(s5.season_number, 5);
});

test('searchSeries emits onPrimaryResults immediately and skips redundant expandSeasons when primary already covers contiguous seasons + upcoming (#315)', async () => {
  const { searchSeries } = require('./series-search');
  const primaryEmits = [];
  let expandCalls = 0;
  const search = async () => ({
    success: true,
    results: [
      { series_id: '7691938290202577944', series_title: '公路求生榜一第一季', episode_count: 132 },
      { series_id: '7717682679008742424', series_title: '公路求生榜一第四季', episode_count: 191 },
      { series_id: '7708355462780947518', series_title: '公路求生榜一第三季', episode_count: 207 },
      { series_id: '7700477891418524696', series_title: '公路求生榜一第二季', episode_count: 172 },
      { series_id: '7718788359488818238', series_title: '公路求生榜一第五季', episode_count: 0, upcoming: true, preview_badge: '预告' },
    ],
  });
  const res = await searchSeries('公路求生榜一', search, [], {
    expandSeasons: async () => { expandCalls += 1; return { success: true, results: [] }; },
    onPrimaryResults: (payload) => primaryEmits.push(payload),
  });
  assert.equal(res.success, true);
  assert.equal(expandCalls, 0, 'contiguous 1..5 with upcoming already in primary should skip redundant plan/v call');
  assert.equal(primaryEmits.length, 1);
  assert.equal(primaryEmits[0].stage, 'primary');
  assert.deepEqual(
    res.results.map(item => [item.series_title, item.season_number, Boolean(item.upcoming)]),
    [
      ['公路求生榜一第一季', 1, false],
      ['公路求生榜一第二季', 2, false],
      ['公路求生榜一第三季', 3, false],
      ['公路求生榜一第四季', 4, false],
      ['公路求生榜一第五季', 5, true],
    ],
  );
});
