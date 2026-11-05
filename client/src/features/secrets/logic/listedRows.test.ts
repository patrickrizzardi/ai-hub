import { expect, test } from 'bun:test';

import { postgresAttachment } from '../../services/attachmentsHub';
import { mergeVariables } from '../../services/logic/variables';
import { secretView } from '../testServer';
import { listedRows, rowKey, rowMatches } from './listedRows';

const attachment = postgresAttachment({
  id: 4,
  projectId: 2,
  projectName: 'Storefront',
  databases: ['shop'],
  extras: [['TEST_DATABASE_URL', 'url', 'shop', 'Test database']],
});
const variables = mergeVariables([], attachment) ?? [];

// Bug: the project's list shows the attachment's own six variables (they are shown on the
// Credentials tab) or lists them after the typed ones, a project's typed secret leaves the list when
// a service variable joins it, or the search cannot find a variable by where it comes from. Tier:
// Medium (what the Secrets lists are made of).
test('the list holds the service extras ahead of the typed secrets, and finds them by their source', () => {
  const typed = secretView(31, { projectId: 2, envName: 'SENTRY_DSN', name: 'Sentry DSN' });
  const hub = secretView(32, { kind: 'git', projectId: null, envName: null });
  const rows = listedRows([typed, hub], variables);
  expect(rows.map(rowKey)).toEqual([`service-${attachment.env.at(-1)?.id}`, 'secret-31']);
  expect(rows.filter((row) => rowMatches(row, 'postgres 17'))).toHaveLength(1);
  expect(rows.filter((row) => rowMatches(row, 'sentry'))).toHaveLength(1);
  expect(rows.filter((row) => rowMatches(row, ''))).toHaveLength(2);
});
