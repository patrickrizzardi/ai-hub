import { expect, test } from 'bun:test';

import type { ObserverView, SessionTreeEntry } from '../api/types';
import { sessionEntry } from '../testServer';
import { observerLine, stripShows, watchedSessionIds, watchesLine } from './observers';
import { suggestionsOfCalls } from './suggestions';
import type { ToolCall } from './tools';

const observer = (over: Partial<ObserverView> = {}): ObserverView => ({
  sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
  agentId: 9,
  agentName: 'Security Reviewer',
  watches: [2],
  state: 'idle',
  pause: 'none',
  hold: null,
  lastOutcome: 'finished',
  lastRunAt: '2026-12-12T10:00:00.000Z',
  suggestions: 1,
  earlierSuggestions: 0,
  ...over,
});

const minutesLater = (minutes: number): number =>
  Date.parse('2026-12-12T10:00:00.000Z') + minutes * 60_000;

// Bug: an observer's marks land on the wrong rows, so Chief reads who watches whom wrongly: the
// watched agent's second session left unmarked, or an unwatched agent marked. Tier: Low.
test('an observer marks every session of each agent it watches and no other', () => {
  const tree: Array<SessionTreeEntry> = [
    sessionEntry('11111111-1111-4111-8111-111111111111', { agentId: 1 }),
    sessionEntry('22222222-2222-4222-8222-222222222222', { agentId: 2 }),
    sessionEntry('33333333-3333-4333-8333-333333333333', { agentId: 2 }),
    sessionEntry('44444444-4444-4444-8444-444444444444', { agentId: 3 }),
  ];
  expect([...watchedSessionIds(tree, observer({ watches: [2] }))]).toEqual([
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333',
  ]);
  expect(watchedSessionIds(tree, observer({ watches: [] })).size).toBe(0);
});

// Bug: the strip says "looking" for an observer that failed or is paused, or hides from Running
// while it is looking, so Chief cannot tell whether it is working. Tier: Low.
test('the strip reads looking, between looks, paused, failed and finished, and shows under the filter that fits', () => {
  const names = ['Backend Engineer'];
  const at = minutesLater(4);
  expect(observerLine(observer({ state: 'running' }), names, at, false).tone).toBe('looking');
  expect(observerLine(observer(), names, at, false)).toEqual({
    tone: 'idle',
    step: 'Watching · last look 4m ago',
  });
  expect(observerLine(observer({ pause: 'paused' }), names, at, false).tone).toBe('paused');
  expect(observerLine(observer({ lastOutcome: 'failed' }), names, at, false).tone).toBe('failed');
  expect(observerLine(observer(), names, at, true).step).toBe('Tree finished · last look 4m ago');

  const looking = [observer({ state: 'running' })];
  const between = [observer()];
  expect(stripShows('running', between, true)).toBe(false);
  expect(stripShows('running', looking, true)).toBe(true);
  expect(stripShows('running', between, false)).toBe(true);
  expect(stripShows('all', between, true)).toBe(false);
  expect(stripShows('all', looking, true)).toBe(true);
  expect(stripShows('all', between, false)).toBe(true);
  expect(stripShows('done', between, true)).toBe(true);
  expect(stripShows('done', between, false)).toBe(false);
  expect(stripShows('all', [], false)).toBe(false);
  expect(watchesLine(['A', 'B', 'C', 'D'], true)).toBe('Watched A, B, C and 1 more');
});

const call = (id: string, targetId: string): ToolCall => ({
  id,
  name: 'mcp__hub__suggest',
  label: `suggest ${targetId}`,
  startedAt: 0,
  result: {
    ok: true,
    output: `Suggestion sent to session ${targetId} (Backend Engineer).`,
    durationMs: 10,
  },
  over: true,
});

// Bug: with suggestions to two sessions interleaved, a block shows the words that went to the
// other session. Tier: Low.
test('each suggest call takes the nth words its target received, even when calls to two targets interleave', () => {
  const infos = suggestionsOfCalls(
    [call('c1', 'T1'), call('c2', 'T2'), call('c3', 'T1')],
    new Map([
      ['T1', ['first to T1', 'second to T1']],
      ['T2', ['only to T2']],
    ]),
  );
  expect(infos.get('c1')?.text).toBe('first to T1');
  expect(infos.get('c2')?.text).toBe('only to T2');
  expect(infos.get('c3')?.text).toBe('second to T1');
  expect(suggestionsOfCalls([call('c4', 'T3')], new Map()).get('c4')?.text).toBeNull();
});
