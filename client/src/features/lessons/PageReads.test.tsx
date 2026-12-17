import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeLessonsServer, LessonsHarness } from './testServer';

afterEach(cleanup);

const pageLists = [
  '/projects',
  '/agents',
  '/hub-suggestions',
  '/board/reviews',
  '/lessons',
] as const;

test('Medium: /lessons read projects and hub suggestions twice on load, and again on every tab switch and focus: each is read once', async () => {
  const server = fakeLessonsServer([], [], []);
  const reads = new Map<string, number>();
  const user = userEvent.setup();
  render(
    <LessonsHarness
      transport={{
        ...server.transport,
        fetch: async (input, init) => {
          if ((init?.method ?? 'GET') === 'GET') {
            const path = input.replace(/^\/api\/v1/, '');
            reads.set(path, (reads.get(path) ?? 0) + 1);
          }
          return server.transport.fetch(input, init);
        },
      }}
    />,
  );
  await screen.findByRole('tablist', { name: 'Lessons page' });

  await user.click(screen.getByRole('tab', { name: /Hub suggestions/ }));
  await screen.findByText('No hub suggestions yet');
  await user.click(screen.getByRole('tab', { name: /^Lessons/ }));
  await act(async () => {
    window.dispatchEvent(new Event('visibilitychange'));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });

  for (const path of pageLists) {
    expect([path, reads.get(path)]).toEqual([path, 1]);
  }
});
