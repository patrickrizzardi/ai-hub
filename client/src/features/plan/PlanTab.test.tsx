import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { makePlan, makeTask, makeTodo } from '../board/fixtures';
import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';

afterEach(cleanup);

// Medium tier (the Plan section's flow), the network mocked at the HTTP boundary. Catches: the Plan
// tab missing or not reading the project's plan tree; a picked step that does not write its whole
// chain (step, card, child plan in its parent) to the trail, marks another row as the one viewed,
// or leaves the pane on something else.
test('opening the Plan tab and picking a step writes its chain to the trail and marks its row', async () => {
  const server = fakeProjectsServer({
    plans: [
      makePlan(1, { title: 'Big', level: 'strategic', style: 'okr' }),
      makePlan(2, { title: 'Small', parentPlanId: 1, level: 'operational', style: 'rapid' }),
    ],
    tasks: [
      makeTask(10, { planId: 2, title: 'Write the tables', status: 'done' }),
      makeTask(11, {
        planId: 2,
        title: 'Store the record',
        status: 'inProgress',
        dependsOn: [10],
      }),
    ],
    todos: [
      makeTodo(100, 11, { text: 'Save the measures', done: true }),
      makeTodo(101, 11, { text: 'Run the chain test' }),
    ],
  });
  const user = userEvent.setup();
  render(<ProjectsHarness transport={server.transport} entry="/projects/1" />);

  await user.click(await screen.findByRole('tab', { name: /Plan/ }));
  const tree = await screen.findByRole('tree', { name: /Plan, from the big plan/ });
  const step = within(tree).getByRole('treeitem', { name: 'Save the measures' });
  await user.click(within(step).getByRole('button', { name: /Save the measures/ }));

  const trail = screen.getByRole('navigation', { name: 'Trail' });
  expect(
    within(trail)
      .getAllByRole('button')
      .map((crumb) => crumb.textContent),
  ).toEqual([
    'Step 1 of 2: Save the measures',
    'Card #11, 2nd of 2 in Small',
    'P-2, 1st of 1 in Big',
  ]);
  const picked = within(tree).getByRole('treeitem', { current: true });
  expect(picked.getAttribute('aria-label')).toBe('Save the measures');
  expect(within(picked).getByText('viewing')).toBeTruthy();
  expect(within(tree).getAllByRole('treeitem', { current: true })).toHaveLength(1);
  expect(
    within(screen.getByRole('complementary', { name: 'The picked item' })).getByRole('heading', {
      level: 2,
    }).textContent,
  ).toBe('Save the measures');
});
