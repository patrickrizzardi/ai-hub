import { expect, test } from 'bun:test';

import { localInputValue, localIso, momentLabel } from './time';
import type { TriggerForm } from './trigger';
import { buildTrigger } from './trigger';

const blank: TriggerForm = { kind: 'text', text: '', cardId: '', at: '', path: '' };
const noon = new Date(2026, 10, 2, 12, 0).getTime();

// Bug: a trigger is sent that the hub reads as another moment or another path (a date sent without
// the owner's offset lands hours off; a blank or padded path is stored as typed), or a form with
// nothing in it parks the card anyway. Tier: High (a validator that builds what the hub stores and
// acts on).
test.each([
  ['text', { ...blank, text: '  Next quarter ' }, { kind: 'text', text: 'Next quarter' }],
  ['card', { ...blank, kind: 'card', cardId: '7' }, { kind: 'cardDone', taskId: 7 }],
  [
    'file',
    { ...blank, kind: 'file', path: ' server/modules/board/** ' },
    { kind: 'fileChange', path: 'server/modules/board/**' },
  ],
] as const)('buildTrigger: a %s form becomes its trigger', (_name, form, trigger) => {
  expect(buildTrigger(form, 3, noon)).toEqual({ trigger, problem: null });
});

test.each([
  ['empty text', { ...blank, text: '   ' }, 'Say what should bring it back', 2],
  ['no card picked', { ...blank, kind: 'card' }, 'Pick the card whose Done', 2],
  ['no card exists', { ...blank, kind: 'card' }, 'There is no other open card', 0],
  ['no date', { ...blank, kind: 'date' }, 'Pick a date and time.', 2],
  ['a date that is not one', { ...blank, kind: 'date', at: 'soon' }, 'Pick a date and time.', 2],
  [
    'the present moment',
    { ...blank, kind: 'date', at: '2026-11-02T12:00' },
    'That moment has already passed. Pick a later one.',
    2,
  ],
  [
    'a past moment',
    { ...blank, kind: 'date', at: '2026-10-01T09:00' },
    'That moment has already passed. Pick a later one.',
    2,
  ],
  ['no path', { ...blank, kind: 'file', path: '  ' }, 'Name a file, folder or glob to watch.', 2],
] as const)('buildTrigger: %s is refused with its reason', (_name, form, problem, openCards) => {
  const built = buildTrigger(form, openCards, noon);
  expect(built.trigger).toBeNull();
  expect(built.problem).toContain(problem);
});

test('buildTrigger: a date after now is sent as the moment typed, with the owner offset', () => {
  const built = buildTrigger({ ...blank, kind: 'date', at: '2026-11-09T09:00' }, 2, noon);
  expect(built.trigger?.kind).toBe('date');
  const at = built.trigger?.kind === 'date' ? built.trigger.at : '';
  expect(at).toMatch(/^2026-11-09T09:00:00[+-]\d{2}:\d{2}$/);
  expect(Date.parse(at)).toBe(new Date(2026, 10, 9, 9, 0).getTime());
});

// Bug: the offset is dropped or its sign flipped, so an owner east or west of UTC parks a card for
// the wrong hour; or editing a trigger reopens it showing UTC. Tier: High (date handling).
test('local time round-trips through the ISO the hub stores', () => {
  expect(localIso('nonsense')).toBeNull();
  const iso = localIso('2026-11-09T09:30') ?? '';
  expect(Date.parse(iso)).toBe(new Date(2026, 10, 9, 9, 30).getTime());
  expect(localInputValue(iso)).toBe('2026-11-09T09:30');
  expect(localInputValue('nonsense')).toBe('');
});

// Bug: a date trigger reads as a bare ISO string or the wrong weekday and hour on the card. Tier:
// Medium (what a parked card says brings it back).
test('a trigger moment reads as weekday, month day and time in local time', () => {
  const label = momentLabel(new Date(2026, 10, 9, 9, 0).toISOString());
  expect(label.replace(/\s/g, ' ')).toBe('Mon, Nov 9, 9:00 AM');
});
