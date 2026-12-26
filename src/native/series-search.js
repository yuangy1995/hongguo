const { seasonTitle, sourceOf } = require('./watch-history');

const normalizeTitle = title => String(title || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

function matchScore(title, keywordNorm, baseNorm) {
  if (!keywordNorm) return 2;
  const titleNorm = normalizeTitle(title);
  if (!titleNorm) return 2;
  if (titleNorm === keywordNorm) return 0;
  if (titleNorm.includes(keywordNorm)) return 1;
  if (baseNorm && baseNorm.length >= 2) {
    const parsed = seasonTitle(title);
    const titleBaseNorm = normalizeTitle(parsed.base);
    if (titleBaseNorm === baseNorm || titleNorm.includes(baseNorm)
      || (titleBaseNorm && baseNorm.includes(titleBaseNorm) && titleBaseNorm.length >= 2)) {
      return 1;
    }
  }
  return 2;
}

function parseChineseSeasonNumeral(raw) {
  const digits = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (/^[二三四五六七八九]$/.test(raw)) return digits[raw];
  if (raw === '十') return 10;
  const tens = raw.match(/^([二三])?十([一二三四五六七八九])?$/);
  if (!tens) return null;
  const num = (tens[1] ? digits[tens[1]] : 1) * 10 + (tens[2] ? digits[tens[2]] : 0);
  return num >= 2 && num <= 30 ? num : null;
}

function parseTrailingBareSeason(rawTitle) {
  const text = String(rawTitle || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const parsed = seasonTitle(text);
  if (parsed.invalid || parsed.explicit) return null;
  const arabic = text.match(/^(.*[^\da-z])(\d{1,2})$/i);
  if (arabic) {
    const prefixNorm = normalizeTitle(arabic[1]);
    const num = Number(arabic[2]);
    if (prefixNorm.length >= 2 && Number.isSafeInteger(num) && num >= 2 && num <= 30) {
      return { prefixNorm, num };
    }
  }
  const chinese = text.match(/^(.*?)([二三四五六七八九十]{1,3})$/);
  if (chinese) {
    const prefixNorm = normalizeTitle(chinese[1]);
    const num = parseChineseSeasonNumeral(chinese[2]);
    if (prefixNorm.length >= 2 && num !== null) {
      return { prefixNorm, num };
    }
  }
  return null;
}

function resolveFamilySeasonMap(items) {
  const parsedList = items.map(item => {
    const id = String(item?.series_id || '');
    const title = String(item?.series_title || '');
    const parsed = seasonTitle(title);
    const normBase = parsed.base && !parsed.invalid ? normalizeTitle(parsed.base) : '';
    const trailing = !parsed.explicit && !parsed.invalid ? parseTrailingBareSeason(title) : null;
    return { id, parsed, normBase, trailing };
  });
  const explicitBases = new Set();
  const plainBases = new Set();
  const prefixCounts = new Map();
  for (const entry of parsedList) {
    if (entry.parsed.invalid || !entry.normBase) continue;
    if (entry.parsed.explicit) explicitBases.add(entry.normBase);
    else plainBases.add(entry.normBase);
    if (entry.trailing) {
      prefixCounts.set(entry.trailing.prefixNorm, (prefixCounts.get(entry.trailing.prefixNorm) || 0) + 1);
    }
  }
  const seasonById = new Map();
  let hasNumberedSeason = false;
  for (const entry of parsedList) {
    if (!entry.id) continue;
    let season = 1;
    let explicitOrPaired = false;
    if (entry.parsed.invalid) {
      season = 1;
    } else if (entry.parsed.explicit) {
      season = entry.parsed.season;
      explicitOrPaired = true;
    } else if (entry.normBase && explicitBases.has(entry.normBase)) {
      season = 1;
      explicitOrPaired = true;
    } else if (
      entry.trailing
      && (plainBases.has(entry.trailing.prefixNorm) || (prefixCounts.get(entry.trailing.prefixNorm) || 0) >= 2)
    ) {
      season = entry.trailing.num;
      explicitOrPaired = true;
    } else {
      season = entry.parsed.season;
    }
    if (explicitOrPaired && season > 1) hasNumberedSeason = true;
    seasonById.set(entry.id, season);
  }
  return { seasonById, hasNumberedSeason };
}

function rankedUnique(results, keyword, familyById = new Map()) {
  const keywordNorm = normalizeTitle(keyword);
  const parsedKeyword = seasonTitle(keyword);
  const baseNorm = parsedKeyword.base && !parsedKeyword.invalid ? normalizeTitle(parsedKeyword.base) : '';
  const deduped = [];
  const byId = new Map();
  for (const item of results) {
    if (!item?.series_id || !item.series_title) continue;
    const id = String(item.series_id);
    const existing = byId.get(id);
    if (existing) {
      if (!existing.cover && item.cover) existing.cover = item.cover;
      if (!existing.episode_count && item.episode_count) existing.episode_count = item.episode_count;
      if (!existing.rating && item.rating) existing.rating = item.rating;
      if (!existing.heat && item.heat) existing.heat = item.heat;
      if (!existing.description && item.description) existing.description = item.description;
      if ((!existing.tags || !existing.tags.length) && Array.isArray(item.tags) && item.tags.length) existing.tags = item.tags;
      if (item.same_series) existing.same_series = true;
      continue;
    }
    const copy = { ...item, series_id: id };
    byId.set(id, copy);
    deduped.push(copy);
  }

  const familyStats = new Map();
  const familyMembers = new Map();
  deduped.forEach((item, index) => {
    const id = item.series_id;
    const itemScore = matchScore(item.series_title, keywordNorm, baseNorm);
    const familyId = familyById.get(id) || '';
    if (familyId) {
      const current = familyStats.get(familyId) || { score: 2, firstIndex: index, count: 0 };
      current.score = Math.min(current.score, itemScore);
      current.firstIndex = Math.min(current.firstIndex, index);
      current.count += 1;
      familyStats.set(familyId, current);
      const members = familyMembers.get(familyId) || [];
      members.push(item);
      familyMembers.set(familyId, members);
    }
  });
  const familySeasonMaps = new Map();
  for (const [familyId, members] of familyMembers.entries()) {
    if (members.length > 1) familySeasonMaps.set(familyId, resolveFamilySeasonMap(members).seasonById);
  }

  const decorated = deduped.map((item, index) => {
    const id = item.series_id;
    const itemScore = matchScore(item.series_title, keywordNorm, baseNorm);
    const familyId = familyById.get(id) || '';
    const stats = familyId ? familyStats.get(familyId) : null;
    const inMultiSeasonFamily = Boolean(stats && stats.count > 1);
    const groupScore = inMultiSeasonFamily ? stats.score : itemScore;
    const groupOrder = inMultiSeasonFamily ? stats.firstIndex : index;
    const seasonNum = inMultiSeasonFamily ? (familySeasonMaps.get(familyId)?.get(id) || 1) : 1;
    const enriched = inMultiSeasonFamily
      ? {
          ...item,
          same_series: true,
          series_family_id: familyId,
          season_number: seasonNum,
          season_count: stats.count,
          ...(groupScore <= 1 ? { series_group_relevance: groupScore } : {}),
        }
      : item;
    return {
      item: enriched,
      index,
      familyId: inMultiSeasonFamily ? familyId : `single:${id}`,
      groupScore,
      groupOrder,
      seasonNum,
    };
  });

  decorated.sort((left, right) => {
    if (left.groupScore !== right.groupScore) return left.groupScore - right.groupScore;
    if (left.familyId === right.familyId) {
      if (left.seasonNum !== right.seasonNum) return left.seasonNum - right.seasonNum;
      return left.index - right.index;
    }
    if (left.groupOrder !== right.groupOrder) return left.groupOrder - right.groupOrder;
    return left.index - right.index;
  });

  return decorated.map(entry => entry.item);
}

function seasonQueries(base, season, unit = '季') {
  if (!base || !Number.isInteger(season) || season < 1 || season > 99) return [];
  const digits = '零一二三四五六七八九';
  const chinese = season < 10 ? digits[season] : `${season < 20 ? '' : digits[Math.floor(season / 10)]}十${season % 10 ? digits[season % 10] : ''}`;
  const suffix = unit === '部' ? '部' : '季';
  return [`${base}第${chinese}${suffix}`, `${base}第${season}${suffix}`];
}

function pickExpansionSeeds(results, keyword, limit = 3) {
  const keywordNorm = normalizeTitle(keyword);
  const parsedKeyword = seasonTitle(keyword);
  const baseNorm = parsedKeyword.base && !parsedKeyword.invalid ? normalizeTitle(parsedKeyword.base) : '';
  const scored = results
    .filter(item => item?.series_id && item.series_title && sourceOf(String(item.series_id)) === 'hongguo')
    .map((item, index) => ({
      item,
      index,
      score: matchScore(item.series_title, keywordNorm, baseNorm),
      baseKey: seasonTitle(item.series_title).base || normalizeTitle(item.series_title),
    }))
    .sort((left, right) => (left.score - right.score) || (left.index - right.index));

  // Only expand title-relevant hits; never fan out unrelated results into multi-season families.
  const pool = scored.filter(entry => entry.score <= 1);
  const primary = [];
  const secondary = [];
  const seenIds = new Set();
  const seenBases = new Set();

  for (const entry of pool) {
    const id = String(entry.item.series_id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    if (!seenBases.has(entry.baseKey) && primary.length < 2) {
      seenBases.add(entry.baseKey);
      primary.push(entry.item);
    } else if (primary.length + secondary.length < limit) {
      secondary.push(entry.item);
    }
    if (primary.length + secondary.length >= limit) break;
  }
  return { primary, secondary };
}

async function expandResultSeasons(primaryResults, keyword, expandSeasons, deadline) {
  const familyById = new Map();
  const expandedItems = [];
  let expandedCount = 0;
  let expandedMatchesQuery = false;
  if (typeof expandSeasons !== 'function' || !primaryResults.length) {
    return { familyById, expandedItems, expandedCount, expandedMatchesQuery };
  }
  const { primary, secondary } = pickExpansionSeeds(primaryResults, keyword, 3);
  if (!primary.length) return { familyById, expandedItems, expandedCount, expandedMatchesQuery };

  const expandBudget = deadline ? Math.min(deadline, Date.now() + 3500) : Date.now() + 3500;
  if (expandBudget - Date.now() < 400) return { familyById, expandedItems, expandedCount, expandedMatchesQuery };

  const parsedKeyword = seasonTitle(keyword);
  const keywordNorm = normalizeTitle(keyword);
  const queryBaseNorm = parsedKeyword.base && !parsedKeyword.invalid ? normalizeTitle(parsedKeyword.base) : '';
  const coveredIds = new Set();
  const registerFamily = (seed, siblings) => {
    const seedId = String(seed.series_id);
    const otherSiblings = siblings.filter(item => String(item.series_id) !== seedId);
    if (!otherSiblings.length) return;
    const memberIds = [seedId, ...otherSiblings.map(item => String(item.series_id))];
    const existingFamilies = new Set(memberIds.map(id => familyById.get(id)).filter(Boolean));
    const targetFamily = existingFamilies.values().next().value || seedId;
    if (existingFamilies.size > 1) {
      for (const [id, fam] of familyById.entries()) {
        if (existingFamilies.has(fam)) familyById.set(id, targetFamily);
      }
    }
    for (const memberId of memberIds) {
      familyById.set(memberId, targetFamily);
      coveredIds.add(memberId);
    }
    expandedItems.push(...otherSiblings);
    expandedCount += 1;
    if ([seed, ...otherSiblings].some(item => {
      const titleNorm = normalizeTitle(item.series_title);
      const itemBaseNorm = normalizeTitle(seasonTitle(item.series_title).base);
      return titleNorm === keywordNorm || (queryBaseNorm && itemBaseNorm === queryBaseNorm);
    })) {
      expandedMatchesQuery = true;
    }
  };

  const runBatch = async batch => {
    const settled = await Promise.allSettled(
      batch.map(seed => expandSeasons(String(seed.series_id), { deadline: expandBudget }))
    );
    batch.forEach((seed, idx) => {
      const outcome = settled[idx];
      if (outcome.status !== 'fulfilled') return;
      const response = outcome.value;
      const siblings = Array.isArray(response?.results) ? response.results.filter(item => item?.series_id && item.series_title) : [];
      if (siblings.length) registerFamily(seed, siblings);
    });
  };

  await runBatch(primary);
  const remaining = secondary.filter(seed => !coveredIds.has(String(seed.series_id)));
  if (remaining.length && expandBudget - Date.now() >= 400) {
    await runBatch(remaining);
  }
  return { familyById, expandedItems, expandedCount, expandedMatchesQuery };
}

// The player can read additional pages of the original query; official series-season expansion
// runs when expandSeasons is provided, falling back to at most two bounded season queries.
async function searchSeries(keyword, search, knownSeries = [], { afterSeason = 1, beforeSeason = 0, seasonUnit = '季', deadline = 0, pageLimit = 1, seasonMatch, expandSeasons = null } = {}) {
  const kw = String(keyword || '').trim();
  if (!kw || kw.length > 200) return { success: false, results: [], error: '请输入 1 至 200 字的搜索词' };
  const primary = await search(kw, { fuzzy: true, deadline });
  if (!primary?.success) return primary || { success: false, results: [], error: '搜索暂不可用' };
  const results = [...(primary.results || [])], parsed = seasonTitle(kw);
  let page = primary;
  let incomplete = primary.partial === true;
  for (let number = 2; page.hasMore && number <= pageLimit; number++) {
    if (deadline && Date.now() >= deadline) break;
    try {
      const next = await search(kw, { fuzzy: false, page: number, channel: primary.channel, cursor: page.cursor, deadline });
      if (!next?.success) break;
      results.push(...(next.results || []));
      incomplete ||= next.partial === true;
      page = next;
    } catch { break; }
  }
  if (pageLimit > 1 && page.hasMore) incomplete = true;
  const { familyById, expandedItems, expandedMatchesQuery } = await expandResultSeasons(results, kw, expandSeasons, deadline);
  if (expandedItems.length) results.push(...expandedItems);
  let queries = [];
  if (!expandedMatchesQuery && parsed.base && !parsed.invalid && parsed.season <= 99) {
    if (parsed.explicit) {
      if (!results.some(item => normalizeTitle(item.series_title) === normalizeTitle(kw))) queries = [parsed.base];
    } else {
      const seasons = [...results, ...knownSeries]
        .filter(item => !seasonMatch || seasonMatch(item))
        .map(item => seasonTitle(item.series_title))
        .filter(item => !item.invalid && (seasonMatch || item.base === parsed.base));
      if (seasons.length) {
        const knownSeasons = new Set(seasons.map(item => item.season));
        if (beforeSeason > 1) {
          let prevSeason = Math.min(99, beforeSeason - 1);
          while (prevSeason >= 1 && knownSeasons.has(prevSeason)) prevSeason--;
          queries = seasonQueries(parsed.base, prevSeason, seasonUnit);
        } else {
          let nextSeason = afterSeason + 1;
          while (nextSeason <= 99 && knownSeasons.has(nextSeason)) nextSeason++;
          queries = nextSeason >= 2 ? seasonQueries(parsed.base, nextSeason, seasonUnit) : [];
        }
      }
    }
  }
  const errors = [];
  if (queries.length) {
    if (deadline && Date.now() >= deadline) {
      errors.push('搜索时间预算已用完');
    } else {
      // 并行发起同轮补充季数查询，保持按候选顺序合并结果与错误
      const settled = await Promise.all(queries.map(async query => {
        try {
          const response = await search(query, { fuzzy: false, deadline });
          if (!response?.success) throw new Error(response?.error || '来源未返回结果');
          return { ok: true, results: response.results || [] };
        } catch (error) {
          return { ok: false, message: error.message };
        }
      }));
      for (const item of settled) {
        if (item.ok) results.push(...item.results);
        else errors.push(item.message);
      }
    }
  }
  const supplementError = errors.length ? `补充搜索未完成：${[...new Set(errors)].join('；')}` : '';
  const partialErrors = [primary.error, supplementError].filter(Boolean);
  return { ...primary, results: rankedUnique(results, kw, familyById), ...(incomplete ? { partial: true } : {}), ...(partialErrors.length ? { partial: true, error: partialErrors.join('；') } : {}) };
}

async function findSeriesSeasons(series, localCandidates, search, { localOnly = false, deadline = 0 } = {}) {
  const source = sourceOf(String(series?.series_id));
  const { base, season: currentSeason, invalid } = seasonTitle(series?.series_title);
  if (!source || !base || invalid || currentSeason > 99) return { unsupported: true, results: [] };

  // 红果同一部剧跨季可能在剧名末尾增减「啊」或「呀」。此规则只用于播放器切季。
  const stem = title => title.replace(/[啊呀]$/u, '');
  const matchParticle = source === 'hongguo' && Array.from(stem(base)).length >= 6;
  const sameSeries = candidate => {
    if (sourceOf(String(candidate?.series_id)) !== source) return false;
    const name = seasonTitle(candidate.series_title);
    return !name.invalid && (name.base === base
      || matchParticle && name.explicit && stem(name.base) === stem(base));
  };
  const seasons = new Map();
  const add = (candidates, registered) => {
    for (const candidate of candidates) {
      if (!sameSeries(candidate)) continue;
      const { base: candidateBase, season, explicit } = seasonTitle(candidate.series_title);
      if (season > 99) continue;
      const priority = (explicit ? 2 : 0) + Number(candidateBase === base);
      const previous = seasons.get(season);
      if (previous && (previous.series_id === String(series.series_id) || previous.priority >= priority)) continue;
      seasons.set(season, { season, explicit, registered, priority,
        series_id: String(candidate.series_id), series_title: candidate.series_title });
    }
  };
  const results = () => [...seasons.values()].sort((left, right) => left.season - right.season)
    .map(({ priority, ...item }) => item);
  add([series, ...localCandidates], true);
  if (localOnly) return { results: results() };

  const keyword = matchParticle ? stem(base) : base;
  const lookup = async (query, until) => {
    try {
      const response = await searchSeries(query, search, results(),
        { afterSeason: 0, deadline: until, pageLimit: 6, seasonMatch: sameSeries });
      add(response?.results || [], false);
      return response?.success === true && response.partial !== true;
    } catch {
      return false;
    }
  };
  const canRetryWithFullTitle = keyword !== base;
  const firstDeadline = canRetryWithFullTitle && deadline ? Math.min(deadline, Date.now() + 14000) : deadline;
  let complete = await lookup(keyword, firstDeadline);
  const hasEarlierGap = currentSeason > 1 && Array.from({ length: currentSeason - 1 }, (_, i) => i + 1)
    .some(season => !seasons.has(season));
  if (canRetryWithFullTitle && (hasEarlierGap || seasons.size === 1) && (!deadline || Date.now() < deadline)) {
    const foundWithFullTitle = await lookup(base, deadline);
    complete ||= foundWithFullTitle;
  }
  return { results: results(), partial: !complete };
}

module.exports = { searchSeries, findSeriesSeasons };
