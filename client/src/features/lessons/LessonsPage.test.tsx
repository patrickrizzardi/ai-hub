import type { LessonView } from '@shared/validation/Lesson';
import type { OrgSeatView } from '@shared/validation/Org';
import type { PlanReviewRow } from '@shared/validation/PlanReview';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeLessonsServer, LessonsHarness, pageOf, sessionRow } from './testServer';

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
  dispatchedSessionId: null,
  dispatchedAt: null,
  appliedByAgentId: null,
  fromPlanId: 212,
  appliedPlanIds: [],
  aarItem: null,
  cardTaskId: null,
  cardProjectId: null,
  toDecide: false,
  reopensTo: null,
  version: 1,
  createdAt: '2026-11-05T16:41:00.000Z',
  updatedAt: '2026-11-05T16:41:00.000Z',
  ...over,
});

/** Opens plan #212's review from the plan cards, as the owner does, and answers it. */
const openReview = async (user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> => {
  const list = await screen.findByRole('region', { name: 'Plans' });
  await user.click(
    await within(list).findByRole('button', { name: 'Open review of #212 Lessons store' }),
  );
  return screen.findByRole('region', { name: 'Plan #212 review' });
};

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
// or its count of lessons that need the owner (to decide, or approved and not sent) missing, or the
// count not following a lesson moved here or pushed from elsewhere; the finished plans not grouped by review state; a plan's review losing the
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
  expect(await within(nav).findByRole('link', { name: 'Lessons, 2 waiting' })).toBeTruthy();

  const list = await screen.findByRole('region', { name: 'Plans' });
  expect(within(list).getByRole('group', { name: 'Reviewed' }).textContent).toMatch(
    /Lessons store.*2 lessons · 2 need you/,
  );
  expect(within(list).getByRole('group', { name: 'No review yet' }).textContent).toContain(
    'Board column drag',
  );

  // a plan's card opens its review: the cause with its quote and the line it came from
  const review = await openReview(user);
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
      // the card's id is a copy button of its own, not one of the owner's moves
      .filter((button) => !(button.getAttribute('aria-label') ?? '').startsWith('Copy lesson'))
      .map((button) => button.textContent);
  expect(buttons(pending)).toEqual(['Archive…', 'Approve…']);
  expect(buttons(approved)).toEqual(['Archive…', 'Mark applied', 'Send to an agent']);

  // Approve… opens the Send to panel; Approve only approves without sending
  await user.click(within(pending).getByRole('button', { name: 'Approve…' }));
  const panel = within(pending).getByRole('form', { name: 'Send to an agent' });
  await user.click(within(panel).getByRole('button', { name: 'Approve only' }));
  expect(server.patched('/lessons/1')).toEqual({ status: 'approved', version: 1 });
  // approved and not sent still needs the owner: the count holds
  expect(await within(nav).findByRole('link', { name: 'Lessons, 2 waiting' })).toBeTruthy();
  expect(buttons(pending)).toEqual(['Archive…', 'Mark applied', 'Send to an agent']);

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

  // All lessons: Needs you is the first filter, and holds what the count counts
  await user.click(screen.getByRole('button', { name: 'All lessons' }));
  const all = screen.getByRole('region', { name: 'All lessons' });
  expect(
    within(within(all).getByRole('group', { name: 'Filter' })).getAllByRole('button')[0]
      ?.textContent,
  ).toBe('Needs you1');
  // groups by what each lesson changes; a card names its plan and opens it
  expect(within(all).getByRole('group', { name: 'Planning question' })).toBeTruthy();
  expect(within(all).getByRole('group', { name: 'Rule' })).toBeTruthy();
  const exitTest = within(all).getByRole('article', {
    name: 'An exit test names an error status but not its body',
  });
  await user.click(within(exitTest).getByRole('button', { name: '#212 Lessons store' }));
  expect(screen.getByRole('region', { name: 'Plan #212 review' })).toBeTruthy();
});

// Medium tier (the send flow), the network mocked at the HTTP boundary. Catches: the panel not
// preselecting the agent at the top of the org chart (the one with the owner's line first), so a
// lesson goes to a led agent; the message not prefilled from the lesson, or the owner's edit not
// what is sent; a send not carrying the version read or the target picked; the lesson not showing
// where it went; a sent lesson still counting as needing the owner; the Sent pill word missing
// from All lessons.
test('approving and sending a lesson to the top agent, and sending an approved one to a session', async () => {
  const seat = (id: number, agentId: number): OrgSeatView => ({
    id,
    agentId,
    maxRunning: null,
    x: null,
    y: null,
    groupId: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  });
  const weekly = sessionRow(1, { title: 'Weekly planning', agentId: 2, projectId: null });
  const server = fakeLessonsServer(
    plans,
    [troubled],
    [
      lesson(1, { class: 'An exit test names an error status but not its body', cost: '40 min' }),
      lesson(2, {
        class: 'Spike the schema before the migration',
        changeTargetKind: 'runbook',
        status: 'approved',
        reviewedByKind: 'owner',
        version: 2,
        createdAt: '2026-11-05T16:42:00.000Z',
      }),
    ],
    {
      sessions: [weekly],
      org: {
        // executor (agent 1) and planner (agent 3) lead no one's line in; recon (2) is led by
        // executor; the owner's line goes to planner, so planner is the top agent offered first
        seats: [seat(11, 1), seat(12, 2), seat(13, 3)],
        lines: [
          {
            id: 21,
            fromSeatId: 11,
            toSeatId: 12,
            kind: 'delegate',
            backBrief: false,
            closingChecklist: true,
            createdAt: '2026-10-01T00:00:00.000Z',
            updatedAt: '2026-10-01T00:00:00.000Z',
          },
        ],
        ownerLines: [
          {
            id: 31,
            seatId: 13,
            createdAt: '2026-10-01T00:00:00.000Z',
            updatedAt: '2026-10-01T00:00:00.000Z',
          },
        ],
        groups: [],
        ownerName: 'Grace Hopper',
      },
    },
  );
  const user = userEvent.setup();
  render(<LessonsHarness transport={server.transport} />);
  const nav = screen.getByRole('navigation', { name: 'Sections' });
  expect(await within(nav).findByRole('link', { name: 'Lessons, 2 waiting' })).toBeTruthy();

  const review = await openReview(user);
  const pending = await within(review).findByRole('article', {
    name: 'An exit test names an error status but not its body',
  });
  await user.click(within(pending).getByRole('button', { name: 'Approve…' }));
  const panel = within(pending).getByRole('form', { name: 'Send to an agent' });
  expect(within(panel).getByRole('radio', { name: 'Top agent' }).getAttribute('aria-checked')).toBe(
    'true',
  );
  expect(await within(panel).findByRole('button', { name: 'Top agent: planner' })).toBeTruthy();
  const message = within(panel).getByRole('textbox', { name: 'Message' });
  expect((message as HTMLTextAreaElement).value).toStartWith(
    'Lesson approved from the after action review of #212 Lessons store.',
  );
  expect((message as HTMLTextAreaElement).value).toContain('Cost: 40 min');
  await user.type(message, ' Go.');
  await user.click(within(panel).getByRole('button', { name: 'Approve and send' }));

  const sent = server.posted('/lessons/1/send') as { message: string };
  expect(sent).toMatchObject({ version: 1, target: { agentId: 3, projectId: null } });
  expect(sent.message).toEndWith('From plan: #212 Lessons store Go.');
  expect(await within(pending).findByText(/Sent to/)).toBeTruthy();
  expect(
    await within(pending).findByRole('link', {
      name: 'Lesson: An exit test names an error status but not its body',
    }),
  ).toBeTruthy();
  // sent, so it waits on the agent now: only the approved one is left needing the owner
  expect(await within(nav).findByRole('link', { name: 'Lessons, 1 waiting' })).toBeTruthy();
  expect(pending.textContent).toContain('Sent, waiting on the agent');

  // an approved lesson only sends, here into an existing session
  const approved = within(review).getByRole('article', {
    name: 'Spike the schema before the migration',
  });
  expect(approved.textContent).toContain('Ready to send');
  await user.click(within(approved).getByRole('button', { name: 'Send to an agent' }));
  const again = within(approved).getByRole('form', { name: 'Send to an agent' });
  expect(within(again).queryByRole('button', { name: 'Approve only' })).toBeNull();
  await user.click(within(again).getByRole('radio', { name: 'A session' }));
  await user.click(within(again).getByRole('radio', { name: /Weekly planning/ }));
  await user.click(within(again).getByRole('button', { name: 'Send' }));
  expect(server.posted('/lessons/2/send')).toMatchObject({
    version: 2,
    target: { sessionId: weekly.id },
  });
  expect(await within(approved).findByRole('link', { name: 'Weekly planning' })).toBeTruthy();
  expect(within(approved).getByText(/Sent to/).textContent).toContain('recon');
  expect(within(nav).getByRole('link', { name: 'Lessons' })).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'All lessons' }));
  const all = screen.getByRole('region', { name: 'All lessons' });
  expect(
    within(all).getByRole('article', { name: 'Spike the schema before the migration' }).textContent,
  ).toContain('Sent, waiting on the agent');
});
