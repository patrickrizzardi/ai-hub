import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { ProjectToolchains } from './components/ProjectToolchains';
import { fakeToolchainsServer, ToolchainsHarness } from './testServer';

afterEach(cleanup);

const tab = (server: ReturnType<typeof fakeToolchainsServer>): ReturnType<typeof render> =>
  render(
    <ToolchainsHarness transport={server.transport} entry="/projects/2/toolchains">
      <ProjectToolchains projectId={2} projectName="Game server" />
    </ToolchainsHarness>,
  );

// Bug: a tick on a project's Toolchains tab is not saved until some later step (a reload loses it),
// replaces the other versions ticked instead of adding to them, shows a version ticked that the hub
// refused, or ignores the picks the hub pushes after another tab changed them. A switched-off
// toolchain is offered as a choice. Tier: Medium (the project tab's flow: ticks, an Off group,
// a refusal, a push).
test('ticking saves the whole list at once, an Off toolchain is not offered, a refusal puts the hub’s list back, and pushed picks land', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeToolchainsServer();
  tab(server);

  const node = await screen.findByRole('region', { name: 'Node' });
  expect(within(node).getByText('1 of 3 ticked')).toBeDefined();
  const twenty = within(node).getByRole('checkbox', { name: 'Use Node 20.18.1' });
  expect(twenty.getAttribute('aria-checked')).toBe('false');

  // a tick adds to the picks and saves at once
  await user.click(twenty);
  expect(server.requests.at(-1)).toEqual({
    method: 'PUT',
    path: '/projects/2/toolchains',
    body: {
      picks: [
        { toolchain: 'node', version: '22.11.0' },
        { toolchain: 'node', version: '20.18.1' },
      ],
    },
  });
  expect(await within(node).findByText('2 of 3 ticked')).toBeDefined();
  expect(
    within(node).getByRole('checkbox', { name: 'Use Node 20.18.1' }).getAttribute('aria-checked'),
  ).toBe('true');

  // an untick takes only that version out
  await user.click(within(node).getByRole('checkbox', { name: 'Use Node 22.11.0' }));
  expect(server.requests.at(-1)?.body).toEqual({
    picks: [{ toolchain: 'node', version: '20.18.1' }],
  });
  expect(await within(node).findByText('1 of 3 ticked')).toBeDefined();

  // a toolchain that is off is a reason, not a choice
  const go = screen.getByRole('region', { name: 'Go' });
  expect(within(go).queryByRole('checkbox')).toBeNull();
  expect(go.textContent).toContain('Turned off in Settings › Toolchains');
  expect(within(go).getByRole('link', { name: 'Settings › Toolchains' }).getAttribute('href')).toBe(
    '/settings/toolchains',
  );
  // a toolchain with no versions allowed has nothing to pick, so it is not listed
  expect(screen.queryByRole('region', { name: 'Python' })).toBeNull();

  // the picks another tab saved arrive by push
  act(() => {
    server.push({
      type: 'rowUpdated',
      kind: 'projectToolchains',
      row: {
        projectId: 2,
        picks: [
          { toolchain: 'node', version: '22.11.0' },
          { toolchain: 'node', version: '23.2.0' },
        ],
      },
    });
  });
  expect(await within(node).findByText('2 of 3 ticked')).toBeDefined();
  expect(
    within(node).getByRole('checkbox', { name: 'Use Node 23.2.0' }).getAttribute('aria-checked'),
  ).toBe('true');
  expect(
    within(node).getByRole('checkbox', { name: 'Use Node 20.18.1' }).getAttribute('aria-checked'),
  ).toBe('false');

  // a pick the hub no longer allows (23.2.0 left the list in another tab, which this tab has not
  // heard of yet) is refused in the hub's words, and the box goes back to what the hub holds
  server.setVersion('node', '23.2.0', { allowed: false });
  const another = within(node).getByRole('checkbox', { name: 'Use Node 20.18.1' });
  await user.click(another);
  expect((await screen.findByRole('alert')).textContent).toBe(
    'node 23.2.0 is not an allowed version; allow it in Settings › Toolchains first',
  );
  expect(
    within(node).getByRole('checkbox', { name: 'Use Node 20.18.1' }).getAttribute('aria-checked'),
  ).toBe('false');
});

test('Medium: a tick made while the first save is on its way is dropped, so Node 20 then 23 saves only 20', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeToolchainsServer();
  tab(server);
  const node = await screen.findByRole('region', { name: 'Node' });
  const release = server.holdSaves();

  await user.click(within(node).getByRole('checkbox', { name: 'Use Node 20.18.1' }));
  await user.click(within(node).getByRole('checkbox', { name: 'Use Node 23.2.0' }));
  expect(within(node).getByText('3 of 3 ticked')).toBeDefined();
  release();

  await waitFor(() => {
    expect(server.requests.filter((request) => request.method === 'PUT')).toHaveLength(2);
  });
  expect(server.requests.filter((request) => request.method === 'PUT').at(-1)?.body).toEqual({
    picks: [
      { toolchain: 'node', version: '22.11.0' },
      { toolchain: 'node', version: '20.18.1' },
      { toolchain: 'node', version: '23.2.0' },
    ],
  });
  expect(await within(node).findByText('3 of 3 ticked')).toBeDefined();
  for (const version of ['22.11.0', '20.18.1', '23.2.0']) {
    expect(
      within(node)
        .getByRole('checkbox', { name: `Use Node ${version}` })
        .getAttribute('aria-checked'),
    ).toBe('true');
  }
});

// Bug: a project whose owner has allowed nothing shows an empty list of toolchains with no way
// forward, instead of saying so and linking to where they are allowed. Tier: Medium (the tab's one
// state a caller handles differently, beside the flow above).
test('with nothing allowed in Settings the tab says so and links to Settings › Toolchains', async () => {
  const server = fakeToolchainsServer({ empty: true });
  tab(server);

  expect(await screen.findByText('No toolchains are allowed yet')).toBeDefined();
  expect(
    screen.getByRole('link', { name: 'Open Settings › Toolchains' }).getAttribute('href'),
  ).toBe('/settings/toolchains');
  expect(screen.queryByRole('checkbox')).toBeNull();
});
