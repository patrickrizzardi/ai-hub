import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'bun:test';

import { sessionEntry } from '../testServer';
import type { RunningWindow } from './boundedCache';
import { swapInBoundedReads } from './boundedCache';
import { sessionKeys } from './keys';
import type { SessionView } from './types';

const ids = {
  lead: '00000000-0000-4000-8000-0000000000a1',
  child: '00000000-0000-4000-8000-0000000000a2',
  other: '00000000-0000-4000-8000-0000000000a3',
  unseen: '00000000-0000-4000-8000-0000000000a4',
};

const leadRow = sessionEntry(ids.lead, { projectId: 1, active: false, state: 'idle' });

const heldWith = (rows: Array<SessionView>): QueryClient => {
  const client = new QueryClient();
  client.setQueryData(sessionKeys.projectLeads(1), rows);
  client.setQueryData<RunningWindow>(sessionKeys.running, { rows, truncated: false });
  return client;
};

test.each([
  ['a session below a lead of its project is no lead', { parentSessionId: ids.lead }, false],
  ['a session with no session of the project above it is a lead', { parentSessionId: null }, true],
])(
  'High: a pushed session is added to a project’s leads only when it heads it: %s',
  (_name, over, listed) => {
    const client = heldWith([leadRow]);

    swapInBoundedReads(client, sessionEntry(ids.child, { projectId: 1, ...over }));

    const leads = client.getQueryData<Array<SessionView>>(sessionKeys.projectLeads(1)) ?? [];
    expect(leads.some((row) => row.id === ids.child)).toBe(listed);
  },
);

test('High: a working session whose dispatcher the window holds joins it with no read; one whose dispatcher it lacks asks for the window again', () => {
  const client = heldWith([leadRow]);

  swapInBoundedReads(client, sessionEntry(ids.child, { parentSessionId: ids.lead }));
  swapInBoundedReads(client, sessionEntry(ids.other, { parentSessionId: ids.unseen }));

  const window = client.getQueryData<RunningWindow>(sessionKeys.running);
  expect(window?.rows.map((row) => row.id)).toEqual([ids.lead, ids.child]);
  expect(client.getQueryState(sessionKeys.running)?.isInvalidated).toBe(true);
});
