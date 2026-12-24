import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'bun:test';

import type { SessionFile } from '@shared/validation/SessionFile';

import { rootId, sessionFile } from '../testRoutes';
import { sessionKeys } from './keys';
import { addFile } from './files';

const fileId = (nth: number): string => `88888888-8888-4888-8888-${String(nth).padStart(12, '0')}`;

// Bug: a `fileAdded` event is lost (the sent message shows its files only after a reload), is added
// twice (a row twice in the bubble), keeps the stale copy that has no messageId, or fills a list
// that was never read (a later read would then miss every older file), or leaves out a file an agent
// shared (share_file), so the Media viewer's Video and Files lists miss it until a reload.
// Tier: Medium (the socket's file cache).
test('a file the hub announces joins its session list once, replacing the copy it held', () => {
  const client = new QueryClient();
  const key = sessionKeys.files(rootId);
  const waiting = sessionFile(fileId(1));
  const other = sessionFile(fileId(2));

  addFile(client, waiting);
  expect(client.getQueryData(key)).toBeUndefined();

  client.setQueryData<ReadonlyArray<SessionFile>>(key, [waiting, other]);
  const sent = { ...waiting, messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001' };
  addFile(client, sent);
  expect(client.getQueryData(key)).toEqual([sent, other]);

  const third = sessionFile(fileId(3));
  addFile(client, third);
  expect(client.getQueryData(key)).toEqual([sent, other, third]);

  const shared = sessionFile(fileId(4), { source: 'agent', path: '/tmp/report.pdf' });
  addFile(client, shared);
  expect(client.getQueryData(key)).toEqual([sent, other, third, shared]);
});
