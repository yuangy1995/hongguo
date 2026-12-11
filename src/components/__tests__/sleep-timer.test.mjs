import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSleepTimerState,
  consumeSleepTimerEpisode,
  formatSleepTimerRemaining,
  findNextSeasonCandidate,
  IDLE_SLEEP_TIMER,
} from '../sleepTimerModel.mjs';

test('episode-count sleep timer decrements and stops on final episode', () => {
  let state = createSleepTimerState('episode-3');
  assert.equal(state.kind, 'episodes');
  assert.equal(state.remainingEpisodes, 3);
  assert.equal(formatSleepTimerRemaining(state), '余 3 集');

  let step = consumeSleepTimerEpisode(state);
  assert.equal(step.shouldStop, false);
  assert.equal(step.nextState.remainingEpisodes, 2);

  step = consumeSleepTimerEpisode(step.nextState);
  assert.equal(step.shouldStop, false);
  assert.equal(step.nextState.remainingEpisodes, 1);

  step = consumeSleepTimerEpisode(step.nextState);
  assert.equal(step.shouldStop, true);
  assert.deepEqual(step.nextState, IDLE_SLEEP_TIMER);
});

test('minute sleep timer computes deadline and formats mm:ss countdown', () => {
  const now = 1_000_000;
  const state = createSleepTimerState('minutes-15', now);
  assert.equal(state.kind, 'minutes');
  assert.equal(state.endAt, now + 15 * 60 * 1000);
  assert.equal(formatSleepTimerRemaining(state, now + 65 * 1000), '13:55');
  assert.equal(formatSleepTimerRemaining(state, state.endAt + 5000), '0:00');
});

test('findNextSeasonCandidate picks next playable season or upcoming hint', () => {
  const seasons = [
    { series_id: '101', series_title: '剧第一季', season: 1, playable: true },
    { series_id: '102', series_title: '剧第二季', season: 2, playable: true },
    { series_id: '103', series_title: '剧第三季', season: 3, playable: false, upcoming: true },
  ];
  assert.equal(findNextSeasonCandidate(seasons, '101')?.series_id, '102');
  assert.equal(findNextSeasonCandidate(seasons, '102')?.series_id, '103');
  assert.equal(findNextSeasonCandidate(seasons, '102')?.upcoming, true);
  assert.equal(findNextSeasonCandidate(seasons, '103'), null);
});
