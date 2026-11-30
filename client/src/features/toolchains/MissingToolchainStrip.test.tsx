import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, spyOn, test } from 'bun:test';

import { MissingToolchainStrip } from './components/MissingToolchainStrip';
import { ProjectToolchains } from './components/ProjectToolchains';
import { fakeToolchainsServer, ToolchainsHarness } from './testServer';

afterEach(cleanup);

const missingGo = { toolchain: 'go', label: 'Go', file: 'go.mod' };
const python = { toolchain: 'python', label: 'Python', file: 'pyproject.toml' };

/** The warning's text by a plain selector: a role query over this page's DOM is slow enough to starve a wait. */
const stripText = (): string | null =>
  document.querySelector('[role="status"]')?.textContent ?? null;

const strip = (
  server: ReturnType<typeof fakeToolchainsServer>,
  onOpen: () => void = () => undefined,
  ready = true,
): ReturnType<typeof render> =>
  render(
    <ToolchainsHarness transport={server.transport} entry="/projects/2">
      <MissingToolchainStrip projectId={2} ready={ready} onOpenToolchains={onOpen} />
    </ToolchainsHarness>,
  );

// Bug: the project page says nothing when its repo needs a toolchain the project lacks, names the
// wrong toolchains or files, keeps warning after the toolchain is attached (the picks arrive as a
// push and the missing list is not read again), or has no way to the Toolchains tab. Tier: Medium
// (a user flow: read, warn, attach, clear).
test('names what the repo needs, opens the Toolchains tab, and clears when the picks arrive', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeToolchainsServer({ needs: [python, missingGo] });
  let opened = 0;
  strip(server, () => {
    opened += 1;
  });

  const notice = await screen.findByRole('status');
  expect(notice.textContent).toContain(
    "This repo uses Python and Go (pyproject.toml, go.mod), but neither toolchain is attached, so agents can't build or test them.",
  );
  await user.click(within(notice).getByRole('button', { name: 'Open Toolchains' }));
  expect(opened).toBe(1);

  // one attached: the strip reads again when the hub pushes the picks, and names the one left
  server.setPicks([{ toolchain: 'python', version: '3.13.0' }]);
  act(() => {
    server.push({
      type: 'rowUpdated',
      kind: 'projectToolchains',
      row: { projectId: 2, picks: [{ toolchain: 'python', version: '3.13.0' }] },
    });
  });
  await waitFor(() =>
    expect(stripText()).toContain(
      "This repo uses Go (go.mod), but the Go toolchain isn't attached, so agents can't build or test it.",
    ),
  );

  // the last one attached: the strip is gone
  const both = [
    { toolchain: 'python', version: '3.13.0' },
    { toolchain: 'go', version: '1.22.9' },
  ];
  server.setPicks(both);
  act(() => {
    server.push({
      type: 'rowUpdated',
      kind: 'projectToolchains',
      row: { projectId: 2, picks: both },
    });
  });
  await waitFor(() => expect(stripText()).toBeNull());
});

// Bug: a repo the hub cannot read raises an error page or a false warning on the project page, or is
// swallowed with no trace. It is a warning surface: nothing shows, and the console has the failure.
test('an unreadable repo shows nothing and is logged', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => undefined);
  const server = fakeToolchainsServer({ needs: [missingGo], repoUnreadable: true });
  strip(server);

  await waitFor(() => expect(logged).toHaveBeenCalled());
  expect(stripText()).toBeNull();
  expect(server.requests.some((one) => one.path === '/projects/2/toolchains/missing')).toBe(true);
  logged.mockRestore();
});

// Bug: the Toolchains tab does not say which toolchain the repo needs, so the strip's button lands
// on a list that does not answer it. The needed rows sort first with the chip.
test('the Toolchains tab puts what the repo needs first, with its chip', async () => {
  const server = fakeToolchainsServer({ needs: [missingGo] });
  render(
    <ToolchainsHarness transport={server.transport} entry="/projects/2/toolchains">
      <ProjectToolchains projectId={2} projectName="Game server" />
    </ToolchainsHarness>,
  );

  const go = await screen.findByRole('region', { name: 'Go' });
  expect(within(go).getByText('Used by this repo · not attached')).toBeDefined();
  const names = screen.getAllByRole('region').map((one) => one.getAttribute('aria-label'));
  expect(names.indexOf('Go')).toBeLessThan(names.indexOf('Node'));
  expect(
    within(screen.getByRole('region', { name: 'Node' })).queryByText(
      'Used by this repo · not attached',
    ),
  ).toBeNull();
});
