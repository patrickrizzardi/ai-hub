import { expect, test } from 'bun:test';

import { ApiError } from '../../library/api/http';
import { makePlan, makeTask } from '../fixtures';
import { indexOf } from './model';
import type { PanelError } from './panel';
import { classifyFailure, currentValue, noticeFor } from './panel';

const sent = makeTask(2, { status: 'queued', version: 3, dependsOn: [1] });
const conflict = (message: string, version: number): ApiError =>
  new ApiError(409, message, [], { error: message, current: { ...sent, version } });

// Bug: a stale edit is worded as a refused start (or the reverse), so the person is told to fix
// dependencies when the card only changed under them. The kind is read off the start of the hub's
// 409 message, which carries no structured reason, so this pins the strings the hub sends
// (server/modules/board/moves.ts, tasks.ts). Tier: Medium (the board's boundary with the hub's 409s).
test.each([
  [
    'a newer card is a stale edit, whatever the message',
    conflict('Waiting on #1, not yet at done', 4),
    'stale',
  ],
  [
    'the hub’s dependency refusal at the same version',
    conflict('Waiting on #1, not yet at done', 3),
    'start',
  ],
  [
    'a dependency loop',
    conflict('Those dependencies would make the card wait on itself', 3),
    'loop',
  ],
  ['any other refusal', conflict('The card is already queued', 3), 'failed'],
  ['a failure that never reached the hub', new TypeError('Failed to fetch'), 'failed'],
] as Array<[string, unknown, PanelError['kind']]>)('classifyFailure: %s', (_name, error, kind) => {
  expect(classifyFailure(error, sent).kind).toBe(kind);
});

// Bug: a refused move leaves the person thinking it happened, or names "Done" when the hub's
// dependency gate is lower. Tier: Medium (the words every refused move is shown in).
test('a refused start names the cards short of the hub’s gate, and a stale move says where the card is now', () => {
  const dependency = makeTask(1, { status: 'needsReview' });
  const cards = indexOf([dependency, sent]);

  // needsReview is short of an inReview gate, so the card is listed with the status it is in
  const open = noticeFor(
    { scope: 'move', error: { kind: 'start', message: 'Waiting on #1' } },
    sent,
    cards,
    'inReview',
  );
  expect(open.body).toContain('#1 (Needs review)');
  expect(open.body).toContain('reaches In review');
  expect(open.body).toContain('#2 is Queued');
  expect(open.editsDependencies).toBe(true);

  const stale = noticeFor(
    { scope: 'move', error: { kind: 'stale', message: 'x' } },
    { ...sent, status: 'inProgress' },
    cards,
    'done',
  );
  expect(stale.title).toBe('The move did not happen.');
  expect(stale.body).toContain('In progress now');

  const editing = noticeFor(
    { scope: 'notes', error: { kind: 'stale', message: 'x' } },
    sent,
    cards,
    'done',
  );
  expect(editing.body).toContain('still in the open control');
});

// Bug: after a stale 409 a property editor keeps the owner's draft and hides what the card holds
// now, so the second Save overwrites an agent's change unseen. Tier: Medium (the one function every
// editor's "Now:" line reads).
test('currentValue words what the card holds for each editable field', () => {
  const card = makeTask(2, {
    title: 'REST routes',
    planId: 5,
    dependsOn: [1, 3],
    exitTest: null,
    links: ['docs/a.md'],
    assignedAgent: { id: 1, name: 'executor' },
  });
  const plans = [makePlan(5, { title: 'Task board · backend' })];
  expect(currentValue('title', card, plans, null)).toBe('REST routes');
  expect(currentValue('agent', card, plans, null)).toBe('executor');
  expect(currentValue('project', card, plans, 'ai-hub')).toBe('ai-hub');
  expect(currentValue('plan', card, plans, null)).toBe('Task board · backend');
  expect(currentValue('deps', card, plans, null)).toBe('#1, #3');
  expect(currentValue('exit', card, plans, null)).toBe('Empty');
  expect(currentValue('links', card, plans, null)).toBe('docs/a.md');
});
