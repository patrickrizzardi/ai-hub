import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { afterEach, expect, test } from 'bun:test';

import { fakeServer, LibraryHarness, makeLibrary } from './testServer';

afterEach(cleanup);

// Bug: an agent that reaches a project only through its org group shows no "In <project>" group on its Rules and Runbooks tabs, because the tabs read its direct links alone, so the owner cannot see the project's own rules and runbooks its sessions there get. Tier: Medium (user flow).
test('the Rules and Runbooks tabs list a project the agent reaches only through its group', async () => {
  const user = userEvent.setup();
  const library = makeLibrary();
  const stored = library.agents.find((row) => row.id === 2);
  const [ownRule] = library.rules;
  const [ownRunbook] = library.runbooks;
  if (stored === undefined || ownRule === undefined || ownRunbook === undefined) {
    throw new Error('fixture agent 2, its rule or its runbook is missing');
  }
  stored.projectIds = [];
  stored.groupProjects = [{ projectId: 1, groupId: 7, groupName: 'Engineering' }];
  library.rules.push({ ...ownRule, id: 102, name: 'hub-conventions', projectId: 1 });
  library.runbooks.push({ ...ownRunbook, id: 201, name: 'hub-release', projectId: 1 });
  const server = fakeServer(library);
  render(<LibraryHarness transport={server.transport} entry="/library?section=agents&id=2" />);

  await user.click(await screen.findByRole('tab', { name: /Rules/ }));
  expect(await screen.findByText('In ai-hub')).toBeDefined();
  expect(
    screen.getByRole('checkbox', { name: 'hub-conventions, injected in ai-hub' }),
  ).toBeDefined();
  await user.click(screen.getByRole('tab', { name: /Runbooks/ }));
  expect(await screen.findByText('In ai-hub')).toBeDefined();
  expect(screen.getByRole('checkbox', { name: 'hub-release, injected in ai-hub' })).toBeDefined();
});
