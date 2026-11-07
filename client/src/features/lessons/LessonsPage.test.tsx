import type { LessonView } from '@shared/validation/Lesson';
import type { PlanReviewRow } from '@shared/validation/PlanReview';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeLessonsServer, LessonsHarness, pageOf } from './testServer';

afterEach(cleanup);

const lesson = (id: number, over: Partial<LessonView>): LessonView => ({
  id,
  userId: 1,
  class: `lesson ${id}`,
  cause: 'The planning questions never ask what an error answers with.',
  appliesWhen: 'A card names an HTTP error.',
  changeTargetKind: 'planQuestion',
  changeTarget: 'Does each error status name its body?',
  endState: 'The planning questions carry it.',
  cost: null,
  instanceTaskId: 433,
  instanceSessionId: null,
  status: 'pending',
  statusReason: null,
  writtenByAgentId: 3,
  reviewedByKind: null,
  reviewedByAgentId: null,
  fromPlanId: 212,
  appliedPlanIds: [],
  version: 1,
  createdAt: '2026-11-05T16:41:00.000Z',
  updatedAt: '2026-11-05T16:41:00.000Z',
  ...over,
});

const plans: Array<PlanReviewRow> = [
  {
    id: 212,
    projectId: 1,
    title: 'Lessons store',
    version: 3,
    finished: true,
    closedAt: '2026-11-04T18:30:00.000Z',
    aarStartedAt: '2026-11-04T18:31:00.000Z',
    aar: { kind: 'troubled', submittedAt: '2026-11-05T16:40:00.000Z', submittedByAgentId: 3 },
  },
  {
    id: 201,
    projectId: 1,
    title: 'Board column drag',
    version: 1,
    finished: true,
    closedAt: '2026-10-30T12:00:00.000Z',
    aarStartedAt: null,
    aar: null,
  },
];

const troubled = pageOf(212, 'Lessons store', {
  kind: 'troubled',
  submittedAt: '2026-11-05T16:40:00.000Z',
  submittedByAgentId: 3,
  answers: {
    supposed: 'Agents record lessons as rows.',
    happened: 'Card #433 failed its first verifier round.',
    causes: [
      {
        cause: 'The exit test named the 409 but not its body.',
        quote: '409 answers with no current lesson in the body',
        source: '[card #433 verifier 1]',
      },
    ],
    sustain: [],
    improve: ['Exit tests name error bodies.'],
  },
});

// Medium tier (the Lessons tab's flow), the network mocked at the HTTP boundary. Catches: the tab
// or its count of approved lessons missing, or the count not following a lesson moved here or
// pushed from elsewhere; the finished plans not grouped by review state; a plan's review losing the
// quote and the record line a cause rests on; a lesson offering moves its status cannot take, or a
// move not sent at the version read; a refused move (409) leaving the stale lesson on screen; All
// lessons not grouping by what each lesson changes, or its row not opening the plan.
test('reading a plan review, approving a lesson, and the count following every move', async () => {
  const server = fakeLessonsServer(
    plans,
    [troubled],
    [
      lesson(1, { class: 'An exit test names an error status but not its body' }),
      lesson(2, {
        class: 'A number only the owner can set is decided mid-card',
        changeTargetKind: 'rule',
        status: 'approved',
        reviewedByKind: 'agent',
        reviewedByAgentId: 2,
        version: 2,
        createdAt: '2026-11-05T16:42:00.000Z',
      }),
    ],
  );
  const user = userEvent.setup();
  render(<LessonsHarness transport={server.transport} />);

  const nav = screen.getByRole('navigation', { name: 'Sections' });
  expect(await within(nav).findByRole('link', { name: 'Lessons, 1 waiting' })).toBeTruthy();

  const list = await screen.findByRole('navigation', { name: 'Finished plans' });
  expect(within(list).getByRole('group', { name: 'Reviewed' }).textContent).toContain(
    'Lessons store',
  );
  expect(within(list).getByRole('group', { name: 'Not reviewed' }).textContent).toContain(
    'Board column drag',
  );

  // the first plan opens: the cause with its quote and the line it came from
  const review = screen.getByRole('region', { name: 'Plan #212 review' });
  const why = await within(review).findByRole('region', { name: 'Why was there a difference?' });
  expect(why.textContent).toContain('409 answers with no current lesson in the body');
  expect(why.textContent).toContain('card #433 verifier 1');

  // a pending lesson approves or archives; an approved one archives or is marked applied
  const pending = within(review).getByRole('article', {
    name: 'An exit test names an error status but not its body',
  });
  const approved = within(review).getByRole('article', {
    name: 'A number only the owner can set is decided mid-card',
  });
  const buttons = (card: HTMLElement): Array<string | null> =>
    within(card)
      .getAllByRole('button')
      .map((button) => button.textContent);
  expect(buttons(pending)).toEqual(['Archive…', 'Approve']);
  expect(buttons(approved)).toEqual(['Archive…', 'Mark applied']);

  await user.click(within(pending).getByRole('button', { name: 'Approve' }));
  expect(server.patched('/lessons/1')).toEqual({ status: 'approved', version: 1 });
  expect(await within(nav).findByRole('link', { name: 'Lessons, 2 waiting' })).toBeTruthy();
  expect(buttons(pending)).toEqual(['Archive…', 'Mark applied']);

  // an agent's move elsewhere arrives on the socket
  const held = server.lessons.get(2);
  if (held === undefined) throw new Error('lesson 2');
  const appliedElsewhere: LessonView = { ...held, status: 'applied', version: 3 };
  server.lessons.set(2, appliedElsewhere);
  await server.push({ type: 'rowUpdated', kind: 'lesson', row: appliedElsewhere });
  expect(await within(nav).findByRole('link', { name: 'Lessons, 1 waiting' })).toBeTruthy();

  // a move refused as stale shows the lesson as it is now
  server.refuseNext.add(1);
  await user.click(within(pending).getByRole('button', { name: 'Mark applied' }));
  expect(await within(pending).findByText(/This lesson changed since you loaded it/)).toBeTruthy();

  // All lessons groups by what each lesson changes; a row opens its plan
  await user.click(screen.getByRole('tab', { name: /All lessons/ }));
  const all = screen.getByRole('region', { name: 'All lessons' });
  expect(within(all).getByRole('group', { name: 'Planning question' })).toBeTruthy();
  expect(within(all).getByRole('group', { name: 'Rule' })).toBeTruthy();
  await user.click(
    within(all).getByRole('button', {
      name: 'An exit test names an error status but not its body',
    }),
  );
  expect(screen.getByRole('region', { name: 'Plan #212 review' })).toBeTruthy();
});
