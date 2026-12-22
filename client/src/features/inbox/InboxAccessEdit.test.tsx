import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';

import { proposerSession } from './testCards';
import { fakeInboxServer, InboxHarness } from './testServer';

afterEach(cleanup);

const noAccess = { kind: null, expiresAt: null, until: null, level: null } as const;

// An observe request for 4 hours from an agent that holds nothing.
const sshRequest: LibraryChangeDetail = {
  id: 7,
  kind: 'sshAccess',
  operation: 'create',
  targetId: null,
  targetName: 'SSH access for 4 hours',
  proposerAgentId: 3,
  proposerAgentName: 'Ops Agent',
  proposerSessionId: proposerSession,
  reason: 'The staging certs need a look.',
  status: 'pending',
  changedFields: [],
  decisionNote: null,
  applyError: null,
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  revisedAt: new Date(Date.now() - 60_000).toISOString(),
  updated: false,
  decidedAt: null,
  replacedById: null,
  inChat: false,
  held: false,
  authors: [],
  clash: null,
  blocker: null,
  base: null,
  proposed: {
    name: 'SSH access for 4 hours',
    agentId: 3,
    agentName: 'Ops Agent',
    until: { kind: 'hours', hours: 4 },
    hours: 4,
    level: 'observe',
    atRequest: { effective: noAccess, base: noAccess },
    chatUntil: null,
  },
  current: { effective: noAccess, base: noAccess },
  stale: false,
  impact: null,
};

// Bug: the owner cannot change how long an agent's SSH access lasts when approving it, or the edit
// is not what the Approve button names and sends, or "Back to what was asked" keeps the edit, or an
// approval with no edit sends a body that changes what was asked, or the hub's refusal of the edit
// is not shown beside Approve. Tier: Medium (the Inbox's access-request approval flow).
test('the owner edits the timer of an access request, sees the hub refuse it, and approves the edited grant', async () => {
  const user = userEvent.setup({ delay: null });
  const server = fakeInboxServer([sshRequest]);
  render(<InboxHarness transport={server.transport} />);

  await user.click(await screen.findByRole('option', { name: /SSH access for 4 hours/ }));
  const detail = screen.getByRole('region', { name: 'Selected item' });
  const swap = await within(detail).findByRole('group', { name: 'What approving changes' });
  expect(within(swap).getByText('For 4 hours')).toBeDefined();
  expect(
    within(detail).getByRole('button', { name: 'Approve: SSH observe access for 4 h' }),
  ).toBeDefined();

  // the picker opens on what was asked
  await user.click(within(swap).getByRole('button', { name: 'Edit the timer' }));
  const hours = await screen.findByRole('textbox', { name: 'Hours' });
  expect((hours as HTMLInputElement).value).toBe('4');
  await user.clear(hours);
  await user.type(hours, '2');
  await user.click(screen.getByRole('button', { name: 'Use this timer' }));

  // the swap and Approve show the edited grant
  expect(within(swap).getByText('For 2 hours')).toBeDefined();
  expect(
    within(detail).getByRole('button', { name: 'Approve: SSH observe access for 2 h' }),
  ).toBeDefined();

  // back to what was asked restores the asked grant and label
  await user.click(within(swap).getByRole('button', { name: 'Back to what was asked' }));
  expect(within(swap).getByText('For 4 hours')).toBeDefined();
  expect(
    within(detail).getByRole('button', { name: 'Approve: SSH observe access for 4 h' }),
  ).toBeDefined();
  expect(within(swap).queryByRole('button', { name: 'Back to what was asked' })).toBeNull();

  // edit again; the hub refuses the edit, and the refusal shows in place with the edit kept
  await user.click(within(swap).getByRole('button', { name: 'Edit the timer' }));
  const again = await screen.findByRole('textbox', { name: 'Hours' });
  await user.clear(again);
  await user.type(again, '2');
  await user.click(screen.getByRole('button', { name: 'Use this timer' }));
  server.refuse.set(7, 'That card is already done.');
  await user.click(
    within(detail).getByRole('button', { name: 'Approve: SSH observe access for 2 h' }),
  );
  expect((await within(detail).findByRole('alert')).textContent).toContain(
    'That card is already done.',
  );
  expect(server.posted('/library-changes/7/approve')).toEqual({
    until: { kind: 'hours', hours: 2 },
    revision: 0,
  });

  // the edited grant is approved with its timer
  server.refuse.delete(7);
  await user.click(
    within(detail).getByRole('button', { name: 'Approve: SSH observe access for 2 h' }),
  );
  expect(await within(detail).findByText('Applied.')).toBeDefined();
  expect(server.posted('/library-changes/7/approve')).toEqual({
    until: { kind: 'hours', hours: 2 },
    revision: 0,
  });
});
