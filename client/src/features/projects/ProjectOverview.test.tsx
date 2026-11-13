import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { makePlan, makeTask } from '../board/fixtures';
import { fakeSessionsServer, rootId, sessionEntry } from '../sessions/testServer';
import { wordsOf } from './CardSessionLink';
import { fakeProjectsServer, joinHubs, ProjectsHarness } from './testServer';

afterEach(cleanup);

const planner = { id: 3, name: 'planner' };
const otherProjectLead = '77777777-7777-4777-8777-777777777777';
const chiefOfStaff = '88888888-8888-4888-8888-888888888888';
const dispatchedLead = '99999999-9999-4999-8999-999999999999';

const tab = (name: string): HTMLElement =>
  screen.getByRole('tab', { name: new RegExp(`^${name}`) });

// Medium tier (the project page's Overview, HTTP). Catches: a picked plan that leaves the other
// plans' cards on the board, or counts cancelled cards toward its total; a card that opens no panel,
// or whose panel lacks the link to the session working it; and a dock tile whose Open in Sessions
// lands on the global Sessions page or on no session instead of this project's tab with that
// session open.
test('picking a plan narrows the board, a card opens its panel with its session, and a dock tile opens that session in the Sessions tab', async () => {
  const user = userEvent.setup({ delay: null });
  const projects = fakeProjectsServer({
    plans: [
      makePlan(1, { title: 'Board backend', projectId: 1 }),
      makePlan(2, { title: 'Board frontend', projectId: 1 }),
    ],
    tasks: [
      makeTask(1, { title: 'Schema migration', planId: 1, status: 'done', projectId: 1 }),
      makeTask(2, {
        title: 'Wire the sockets',
        planId: 1,
        status: 'inProgress',
        projectId: 1,
        assignedAgentId: planner.id,
        assignedAgent: planner,
        acceptedSessionId: rootId,
      }),
      makeTask(3, { title: 'Dropped idea', planId: 1, status: 'cancelled', projectId: 1 }),
      makeTask(7, { title: 'Review the schema', planId: 1, status: 'queued', projectId: 1 }),
      makeTask(4, { title: 'Polish the tabs', planId: 2, status: 'backlog', projectId: 1 }),
      makeTask(5, { title: 'Loose end', planId: null, status: 'backlog', projectId: 1 }),
      makeTask(6, { title: 'Other project card', planId: null, status: 'backlog', projectId: 2 }),
    ],
  });
  const sessions = fakeSessionsServer();
  render(<ProjectsHarness transport={joinHubs(projects, sessions)} entry="/projects/1" />);

  // the rail: each plan's done cards out of those not cancelled, who works it
  const rail = await screen.findByRole('complementary', { name: 'Plans' });
  const backend = await within(rail).findByRole('button', { name: /^Board backend/ });
  expect(backend.textContent).toContain('1/3');
  expect(backend.textContent).toContain('planner working');
  expect(
    within(rail)
      .getByRole('button', { name: /^All plans/ })
      .getAttribute('aria-pressed'),
  ).toBe('true');
  expect(await screen.findByText('Polish the tabs')).toBeDefined();
  expect(screen.getByText('Loose end')).toBeDefined();
  expect(screen.queryByText('Other project card')).toBeNull();

  // picking a plan leaves its cards on the board and names it, with a way to its page
  await user.click(backend);
  expect(screen.queryByText('Polish the tabs')).toBeNull();
  expect(screen.queryByText('Loose end')).toBeNull();
  expect(screen.getByText('Review the schema')).toBeDefined();
  expect(screen.getByRole('heading', { name: 'Board backend' })).toBeDefined();
  expect(screen.getByRole('link', { name: 'Open plan' }).getAttribute('href')).toBe(
    '/projects/1/plan?item=plan-1',
  );

  // a card opens its panel over the board, with a link to the session working it
  await user.click(screen.getByText('Wire the sockets'));
  const panel = screen.getByRole('dialog', { name: 'Card' });
  expect(within(panel).getByText(/planner is working on this card/)).toBeDefined();
  expect(
    within(panel)
      .getByRole('link', { name: /Open in Sessions/ })
      .getAttribute('href'),
  ).toBe(`/projects/1/sessions?id=${rootId}`);
  await user.click(within(panel).getByRole('button', { name: 'Close the card' }));

  // a dock tile opens its session in this project's Sessions tab
  const dock = screen.getByRole('region', { name: 'Activity' });
  await user.click(await within(dock).findByRole('link', { name: 'Open planner in Sessions' }));
  expect(tab('Sessions').getAttribute('aria-selected')).toBe('true');
  expect(await screen.findByRole('textbox', { name: 'Message planner' })).toBeDefined();
});

// Medium tier (the Overview's Activity dock, HTTP and the page's socket). Catches: the Activity tile
// said Working for the whole run, because the Overview followed no session's stream, so the tool
// call in progress never reached it and its clock counted from the start of the run.
test('a working tile names the tool call its agent is on once the stream reports it', async () => {
  const projects = fakeProjectsServer();
  render(
    <ProjectsHarness transport={joinHubs(projects, fakeSessionsServer())} entry="/projects/1" />,
  );

  const dock = await screen.findByRole('region', { name: 'Activity' });
  const link = await within(dock).findByRole('link', { name: 'Open planner in Sessions' });
  const tile = link.closest('li');
  if (tile === null) {
    throw new Error('The planner link is not in a dock tile');
  }
  expect(within(tile).getByText('▸ Working')).toBeDefined();
  expect(within(tile).getByTitle('Since this run started')).toBeDefined();

  await projects.openSockets();
  const followed = projects.sentFrames
    .filter((frame) => frame['type'] === 'subscribe')
    .flatMap((frame) => frame['sessionIds'] as Array<string>);
  expect(followed).toContain(rootId);

  await projects.pushFrame({
    type: 'toolUse',
    sessionId: rootId,
    id: 't0',
    name: 'Bash',
    label: 'bun run test',
    startedAt: '2026-10-30T12:00:00.000Z',
  });
  expect(await within(tile).findByText('▸ bun run test')).toBeDefined();
  expect(within(tile).getByTitle('Since its last activity')).toBeDefined();
});

// Medium tier (the project page's Sessions tab, HTTP). Catches: another project's session in this
// project's list, a lead that an agent dispatched into the project missing from it (the tab read
// only the sessions the owner started), a dispatch inside the project listed as a row of its own,
// or a dispatched lead listed with no word on who dispatched it; and New session asking which project when it starts one here (so a session
// starts in a project the tab does not show).
test("the Sessions tab lists only this project's sessions and starts new ones in it", async () => {
  const user = userEvent.setup({ delay: null });
  const projects = fakeProjectsServer();
  const sessions = fakeSessionsServer(
    {},
    {
      others: [
        sessionEntry(otherProjectLead, { projectId: 2, title: 'Release the other project' }),
        // the planner with no project dispatched recon into project 1: a lead there
        sessionEntry(chiefOfStaff, { projectId: null, noProject: true, title: 'Chief of staff' }),
        sessionEntry(dispatchedLead, {
          agentId: 2,
          parentSessionId: chiefOfStaff,
          title: 'Fix the flaky build',
        }),
      ],
    },
  );
  render(<ProjectsHarness transport={joinHubs(projects, sessions)} entry="/projects/1/sessions" />);

  const list = await screen.findByRole('listbox', { name: 'Sessions' });
  expect(await within(list).findByText('Wire session sockets to the composer')).toBeDefined();
  expect(within(list).queryByText('Release the other project')).toBeNull();
  const lead = within(list).getByRole('option', { name: /Fix the flaky build/ });
  expect(lead.textContent).toContain('dispatched by planner');
  // recon, the planner's dispatch inside the project, is no row of its own
  expect(within(list).queryByText('Re-check the seccomp profile')).toBeNull();
  expect(within(list).queryByText('Chief of staff')).toBeNull();

  // Chief can open the dispatched lead and message it
  await user.click(lead);
  expect(await screen.findByRole('textbox', { name: 'Message recon' })).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'New session' }));
  const start = await screen.findByRole('region', { name: 'New session' });
  expect(await within(start).findByRole('radio', { name: /planner/ })).toBeDefined();
  expect(within(start).queryByRole('combobox', { name: 'Project' })).toBeNull();
});

// Medium tier (the header's Talk to lead, HTTP). Catches: a button that opens no conversation or
// another project's, leaves the Overview showing, or opens the lead without the cursor in its
// message box (the owner types into nothing).
test("Talk to lead opens the Sessions tab on the project's lead with the message box focused", async () => {
  const user = userEvent.setup({ delay: null });
  const sessions = fakeSessionsServer();
  render(
    <ProjectsHarness transport={joinHubs(fakeProjectsServer(), sessions)} entry="/projects/1" />,
  );

  await user.click(await screen.findByRole('button', { name: 'Talk to lead' }));

  const box = await screen.findByRole('textbox', { name: 'Message planner' });
  await waitFor(() => expect(document.activeElement).toBe(box));
  expect(tab('Sessions').getAttribute('aria-selected')).toBe('true');
});

// Low tier (wording on the card panel's session link; the Overview test above covers the link
// itself, not this branch). Catches: a failed or stalled session read as "asking you a question",
// which tells the owner something is theirs to answer when it is not.
test.each([
  ['run', false, 'is working on this card'],
  ['wait', false, 'is working on this card'],
  ['need', false, 'is asking you a question on this card'],
  ['run', true, 'is asking you a question on this card'],
  ['fail', false, 'failed on this card'],
  ['stall', false, 'stalled on this card'],
] as const)('a %s session (card waiting on the owner: %p) reads "%s"', (state, waits, words) => {
  expect(wordsOf(state, waits)).toBe(words);
});
