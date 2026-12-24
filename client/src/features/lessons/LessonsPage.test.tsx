import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { LessonsServer } from './testServer';
import { fakeLessonsServer, LessonsHarness } from './testServer';
import { lessonOf, planOf } from './testPlans';

afterEach(cleanup);

const decidePlans = (): Array<LessonReviewPlan> => [
  planOf(32, 1, { lessons: [lessonOf(412, 32), lessonOf(413, 32)] }),
  planOf(31, 2, { lessons: [lessonOf(414, 31)] }),
];

const toastWith = async (text: string): Promise<HTMLElement> => {
  const toast = (await screen.findByText(text)).closest<HTMLElement>('[role="status"]');
  if (toast === null) {
    throw new Error(`The text "${text}" is not in a toast`);
  }
  return toast;
};

const open = async (server: LessonsServer): Promise<void> => {
  render(<LessonsHarness transport={server.transport} />);
  await screen.findByRole('article', { name: /^Plan #32/ });
};

test('Medium: lessons selected across two plans make one card each, landing in each plan project, and the tray lists the numbers', async () => {
  const server = fakeLessonsServer(decidePlans(), []);
  const user = userEvent.setup();
  await open(server);

  await user.click(
    screen.getByRole('checkbox', { name: 'Select all 3 lessons to decide in the plans shown' }),
  );
  const bar = screen.getByRole('region', { name: 'Selected lessons' });
  expect(bar.textContent).toContain('3 selected');
  expect(bar.textContent).toContain('ai-hub 2');
  expect(bar.textContent).toContain('project 2 1');
  await user.click(within(bar).getByRole('button', { name: 'Make 3 cards' }));

  const tray = await screen.findByRole('region', { name: 'Cards made this visit' });
  const numbers = within(within(tray).getByRole('list', { name: 'Card numbers' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent);
  expect(numbers).toEqual(['#3850 ai-hub', '#3851 ai-hub', '#3852 project 2']);
  expect(server.posted('/lessons/cards')).toEqual({
    lessons: [
      { id: 412, version: 1 },
      { id: 413, version: 1 },
      { id: 414, version: 1 },
    ],
  });
  expect(screen.queryByRole('region', { name: 'Selected lessons' })).toBeNull();
});

test('Medium: making cards from one plan header sends only that plan lessons', async () => {
  const server = fakeLessonsServer(decidePlans(), []);
  const user = userEvent.setup();
  await open(server);

  await user.click(screen.getByRole('button', { name: 'Make 2 cards from plan #32' }));

  await screen.findByRole('region', { name: 'Cards made this visit' });
  expect(server.posted('/lessons/cards')).toEqual({
    lessons: [
      { id: 412, version: 1 },
      { id: 413, version: 1 },
    ],
  });
});

test('Medium: one reason rejects every selected lesson, and Undo reopens them', async () => {
  const server = fakeLessonsServer(decidePlans(), []);
  const user = userEvent.setup();
  await open(server);

  await user.click(screen.getByRole('checkbox', { name: 'Select lesson #412' }));
  await user.click(screen.getByRole('checkbox', { name: 'Select lesson #413' }));
  const bar = screen.getByRole('region', { name: 'Selected lessons' });
  await user.click(within(bar).getByRole('button', { name: 'Reject…' }));
  await user.type(within(bar).getByRole('textbox'), 'Already covered by a rule');
  await user.click(within(bar).getByRole('button', { name: 'Reject 2 lessons' }));

  const toast = await toastWith('2 lessons rejected.');
  expect(server.posted('/lessons/reject')).toEqual({
    lessons: [
      { id: 412, version: 1 },
      { id: 413, version: 1 },
    ],
    reason: 'Already covered by a rule',
  });

  await user.click(within(toast).getByRole('button', { name: 'Undo' }));

  await waitFor(() =>
    expect(server.posted('/lessons/reopen')).toEqual({
      lessons: [
        { id: 412, version: 2 },
        { id: 413, version: 2 },
      ],
    }),
  );
  await waitFor(() =>
    expect(screen.getByRole('checkbox', { name: 'Select lesson #412' })).toBeDefined(),
  );
});

test('Medium: asking a stuck review again moves it to being written, and a refused ask names its reason', async () => {
  const server = fakeLessonsServer(
    [
      {
        ...planOf(40, 1, { state: 'stuck', aarStartedAt: '2026-12-20T10:00:00.000Z' }),
        group: 'reviewStuck',
      },
      {
        ...planOf(41, 1, { state: 'stuck', aarStartedAt: '2026-12-20T10:00:00.000Z' }),
        group: 'reviewStuck',
      },
    ],
    [],
  );
  server.refuseAsk.set(41, 'No leader session is left to ask');
  const user = userEvent.setup();
  render(<LessonsHarness transport={server.transport} />);
  await screen.findAllByText(/Plan 4\d title/);
  const stuck = screen.getByRole('region', { name: 'Review stuck' });

  await user.click(within(stuck).getByRole('button', { name: 'Ask again for plan #40' }));
  await user.click(within(stuck).getByRole('button', { name: 'Ask again for plan #41' }));

  const writing = await screen.findByRole('region', { name: 'Review being written' });
  expect(writing.textContent).toContain('plan #40');
  const alert = await within(screen.getByRole('region', { name: 'Review stuck' })).findByRole(
    'alert',
  );
  expect(alert.textContent).toContain('No leader session is left to ask');
});

test('Medium: skipping a stuck review shows a toast whose Undo restores the review', async () => {
  const server = fakeLessonsServer(
    [
      {
        ...planOf(42, 1, { state: 'stuck', aarStartedAt: '2026-12-20T10:00:00.000Z' }),
        group: 'reviewStuck',
      },
    ],
    [],
  );
  const user = userEvent.setup();
  render(<LessonsHarness transport={server.transport} />);
  await screen.findAllByText(/Plan 4\d title/);
  const stuck = screen.getByRole('region', { name: 'Review stuck' });

  await user.click(within(stuck).getByRole('button', { name: 'Skip review of plan #42' }));

  const toast = await toastWith('Review of plan #42 skipped.');
  expect(server.posted('/lesson-reviews/skip')).toEqual({ planIds: [42] });
  await user.click(within(toast).getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(server.posted('/lesson-reviews/unskip')).toEqual({ planIds: [42] }));
});

test('Medium: a review being written turns stuck at its stuckAt with no poll or reload', async () => {
  const stuckAt = new Date(Date.now() + 1500).toISOString();
  const server = fakeLessonsServer(
    [
      {
        ...planOf(50, 1, {
          state: 'beingWritten',
          stuckAt,
          aarStartedAt: '2026-12-23T10:00:00.000Z',
        }),
        group: 'reviewBeingWritten',
      },
    ],
    [],
  );
  let reviewReads = 0;
  render(
    <LessonsHarness
      transport={{
        ...server.transport,
        fetch: async (input, init) => {
          if (input.endsWith('/lesson-reviews') && (init?.method ?? 'GET') === 'GET') {
            reviewReads += 1;
          }
          return server.transport.fetch(input, init);
        },
      }}
    />,
  );
  const writing = await screen.findByRole('region', { name: 'Review being written' });
  expect(writing.textContent).toContain('plan #50');

  const stuck = await screen.findByRole('region', { name: 'Review stuck' }, { timeout: 5000 });

  expect(stuck.textContent).toContain('plan #50');
  expect(screen.queryByRole('region', { name: 'Review being written' })).toBeNull();
  expect(reviewReads).toBe(1);
});
