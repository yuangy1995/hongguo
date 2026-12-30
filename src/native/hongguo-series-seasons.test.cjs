const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fetchHongguoSeriesSeasons, parseSeriesSeasons, resolveMissingSeriesSeasons } = require('./hongguo-series-seasons');
const { preserveLargeJsonIntegers } = require('./app-source');

test('the official selector looks up the exact ID and preserves provider order and upcoming status', async () => {
  const currentId = '7550000000000000006';
  const previousId = '7550000000000000001';
  const sevenId = '7550000000000000007';
  const reservationId = '7550000000000000019';
  const device = { device_id: '1234567', iid: '7654321', cdid: '12345678-1234-1234-1234-123456789012' };
  const cards = await fetchHongguoSeriesSeasons(currentId, {
    identity: async () => device,
    request: async (address, options) => {
      const url = new URL(address);
      assert.equal(options.method, 'GET');
      assert.ok(options.headers['x-medusa']);
      assert.equal(options.headers.Cookie, undefined);
      assert.equal(url.pathname, '/reading/bookapi/plan/v');
      assert.equal(url.searchParams.get('from'), 'single_col_same_ip_series');
      assert.equal(url.searchParams.get('scene'), '10');
      assert.equal(url.searchParams.get('limit'), '0');
      assert.equal(url.searchParams.get('book_id'), currentId);
      assert.equal(url.searchParams.get('filter_ids'), currentId);
      const raw = `{"code":0,"data":[{"title":"其它区块","video_data":[{"series_id":"7550000000000000010","title":"无关剧","season_index":2}]},{"video_data":[
        {"series_id":${previousId},"title":"更名的官方首季","vid":"9000000000000000001","episode_cnt":30,"secondary_info_list":[{"content":"第1季"}]},
        {"series_id":"${currentId}","title":"当前剧集","first_vid":"9000000000000000006","episode_cnt":164,"season_index":6,"secondary_info_list":[{"content":"第3季"}]},
        {"series_id":${sevenId},"title":"新一季","vid":"9000000000000000007","episode_cnt":1,"subscribe_item":{"item_id":${reservationId}},"secondary_info_list":[{"content":"第7季"}]},
        {"series_id":"${previousId}","title":"重复"},
        {"series_id":"7550000000000000020","title":"当前不可播","vid":"9000000000000000020","episode_cnt":4,"disable_play":true}
      ]}]}`;
      return JSON.parse(preserveLargeJsonIntegers(raw, options.preserveLargeIntegerFields));
    },
  });
  assert.deepEqual(cards.map(item => [item.series_id, item.season, item.playable, item.upcoming]), [
    [previousId, 1, true, false], [currentId, 6, true, false], [sevenId, 7, false, true], ['7550000000000000020', null, false, false],
  ]);
  assert.equal(cards[2].reservationId, reservationId);
});

test('101116 without data means no series, other service errors stay retryable', () => {
  for (const payload of [{ code: 0, data: [] }, { code: 0, data: null }, { code: '0' }, { code: 101116, message: 'SERVICE_ERROR', data: null }]) {
    assert.deepEqual(parseSeriesSeasons(payload), []);
  }
  assert.throws(() => parseSeriesSeasons({ code: 0, data: {} }), /格式/);
  assert.throws(() => parseSeriesSeasons({ code: 101116, message: 'SERVICE_ERROR', data: [] }), /未确认/);
  assert.throws(() => parseSeriesSeasons({ code: 101117, message: 'SERVICE_ERROR', data: null }), /未确认/);
});

test('parseSeriesSeasons recovers unique official series block when a delisted season was removed from it', () => {
  const delistedId = '7697148187127073816';
  const seasonOneId = '7690931766034451480';
  const recovered = parseSeriesSeasons({
    code: 0,
    data: [{
      cell_name: '系列剧',
      show_type: 547,
      video_data: [
        { series_id_str: seasonOneId, title: '我的末日列车', first_vid_str: '9001', episode_cnt: 70, season_index: 1 },
      ],
    }],
  }, delistedId);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].series_id, seasonOneId);
  assert.equal(recovered[0].playable, true);
  assert.equal(recovered.currentMissing, true);

  assert.throws(() => parseSeriesSeasons({
    code: 0,
    data: [{
      cell_name: '猜你喜欢',
      show_type: 999,
      video_data: [
        { series_id_str: seasonOneId, title: '无关剧', first_vid_str: '9001', episode_cnt: 70, season_index: 1 },
      ],
    }],
  }, delistedId), /未包含当前剧集/);
});

test('resolveMissingSeriesSeasons handles delisted seasons and 3B strict title fallback without cross-version pollution', async () => {
  const delistedId = '7697148187127073816';
  const seasonOneId = '7690931766034451480';
  const recovered = [{ series_id: seasonOneId, series_title: '我的末日列车', season: 1, playable: true, upcoming: false }];
  Object.defineProperty(recovered, 'currentMissing', { value: true });
  let searchCalls = 0;
  const delistedOut = await resolveMissingSeriesSeasons({
    seriesId: delistedId,
    officialResults: recovered,
    title: '我的末日列车第二季',
    upcoming: true,
    searchApp: async () => { searchCalls++; return { results: [] }; },
  });
  assert.equal(searchCalls, 0, 'recovered official series block needs no extra search');
  assert.equal(delistedOut.currentStatus, 'suspected_delisted');
  assert.deepEqual(delistedOut.results.map(item => item.series_id), [seasonOneId]);

  const xy1 = '7688208873676622872', xy2 = '7701272618531310617', xy3 = '7702263398058167321', altId = '7710165326532447294';
  const fallbackQueries = [];
  const unlinkedOut = await resolveMissingSeriesSeasons({
    seriesId: xy3,
    officialResults: [],
    title: '夕阳红顶流，大爷大妈助我乐坛封神第三季',
    upcoming: true,
    reservationId: xy3,
    searchApp: async keyword => {
      fallbackQueries.push(keyword);
      return {
        results: [
          { series_id: altId, series_title: '娱乐：我是华流救世主', upcoming: false },
          { series_id: xy1, series_title: '夕阳红顶流，大爷大妈助我乐坛封神', upcoming: false },
          { series_id: xy2, series_title: '夕阳红顶流，大爷大妈助我乐坛封神第二季', upcoming: false },
          { series_id: xy3, series_title: '夕阳红顶流，大爷大妈助我乐坛封神第三季', upcoming: true },
        ],
      };
    },
    fetchSeasons: async seedId => {
      assert.equal(seedId, xy1);
      return [
        { series_id: xy1, series_title: '夕阳红顶流，大爷大妈助我乐坛封神', season: 1, playable: true, upcoming: false },
        { series_id: xy2, series_title: '夕阳红顶流，大爷大妈助我乐坛封神第二季', season: 2, playable: true, upcoming: false },
      ];
    },
  });
  assert.deepEqual(fallbackQueries, ['夕阳红顶流，大爷大妈助我乐坛封神']);
  assert.equal(unlinkedOut.currentStatus, undefined, 'active upcoming season found in search is not delisted');
  assert.equal(unlinkedOut.fallbackMatched, true);
  assert.deepEqual(unlinkedOut.results.map(item => [item.series_id, item.season, item.playable, item.upcoming]), [
    [xy1, 1, true, false],
    [xy2, 2, true, false],
    [xy3, 3, false, true],
  ]);
  assert.equal(unlinkedOut.results[2].reservationId, xy3);

  const singleSeasonOut = await resolveMissingSeriesSeasons({
    seriesId: '7700000000000000099',
    officialResults: [],
    title: '普通独立短剧',
    searchApp: async () => { throw new Error('single-season title must not trigger fallback search'); },
  });
  assert.deepEqual(singleSeasonOut, { results: [] });
});
