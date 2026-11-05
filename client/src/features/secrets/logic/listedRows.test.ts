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

// Bug: a hub-held secret (the GitHub token) joins a project's list, or the search cannot find a
// variable by where it comes from. The list's order and its leaving out the attachment's own
// variables are ServiceVariables.test.tsx's. Tier: Medium (what the Secrets lists are made of).
test('the list leaves out the hub-held secrets, and finds a service variable by its source', () => {
  const typed = secretView(31, { projectId: 2, envName: 'SENTRY_DSN', name: 'Sentry DSN' });
  const hub = secretView(32, { kind: 'git', projectId: null, envName: null });
  const rows = listedRows([typed, hub], variables);
  expect(rows.map(rowKey)).not.toContain('secret-32');
  expect(rows.filter((row) => rowMatches(row, 'postgres 17'))).toHaveLength(1);
  expect(rows.filter((row) => rowMatches(row, 'sentry'))).toHaveLength(1);
  expect(rows.filter((row) => rowMatches(row, ''))).toHaveLength(2);
});
