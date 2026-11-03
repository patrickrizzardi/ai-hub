import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import {
  childId,
  fakeSessionsServer,
  HubHarness,
  sessionEntry,
  stored,
} from '@/features/sessions/testServer';

import { makeLibrary } from '../library/testServer';
import { ProjectCentre } from './ProjectCentre';

afterEach(cleanup);

const otherProjectLead = '77777777-7777-4777-8777-777777777777';

// Medium tier (the project page's centre column, HTTP and socket). Catches: a session of another
// project drawn on this project's chart, a pick on the chart that leaves the chat on the lead, or
// a message from the chat that goes to the lead instead of the session it shows.
test('the chart holds only this project, and a session picked on it is the one the chat shows and messages', async () => {
  const server = fakeSessionsServer({
    [childId]: [
      stored(0, 'user', 'Re-check the seccomp profile.'),
      stored(1, 'assistant', 'The profile still allows the bwrap mounts.'),
    ],
  });
  const [project] = makeLibrary().projects;
  if (project === undefined) {
    throw new Error('the library fixture has no project');
  }
  const user = userEvent.setup();
  const { container } = render(
    <HubHarness transport={server.transport} entry={`/projects/${project.id}`}>
      <ProjectCentre project={project} />
    </HubHarness>,
  );
  const recon = await screen.findByRole('button', { name: /^recon, Running$/ });
  await server.socket.open();

  // a lead working in another project is pushed: the hub knows it, this chart does not draw it
  await server.socket.push({
    type: 'rowUpdated',
    kind: 'session',
    row: sessionEntry(otherProjectLead, { projectId: 2, title: 'Release the other project' }),
  });
  expect(container.querySelector(`[data-session="${otherProjectLead}"]`)).toBeNull();
  expect(container.querySelector(`[data-session="${childId}"]`)).not.toBeNull();

  await user.click(recon);
  const chat = screen.getByRole('region', { name: 'Lead chat' });
  expect(within(chat).getByRole('heading', { name: 'recon' })).toBeDefined();
  await within(chat).findByText('The profile still allows the bwrap mounts.');

  fireEvent.change(within(chat).getByRole('textbox', { name: 'Message recon' }), {
    target: { value: 'Check the AppArmor profile too' },
  });
  await user.click(within(chat).getByRole('button', { name: 'Send' }));
  expect(server.socket.sent).toContainEqual({
    type: 'send',
    sessionId: childId,
    text: 'Check the AppArmor profile too',
  });
});
