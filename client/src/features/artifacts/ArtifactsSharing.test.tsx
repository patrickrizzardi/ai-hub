import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import { fakeProjectsServer, ProjectsHarness } from '../projects/testServer';
import { artifactRow } from './testRows';

afterEach(cleanup);

const rows = [
  artifactRow('0b0f1d6e-1111-4a11-8a11-00000000000a', 'Alpha public', {
    projectId: 1,
    sharing: 'public',
    updatedAt: '2026-11-30T10:00:00.000Z',
  }),
  artifactRow('0b0f1d6e-1111-4a11-8a11-00000000000b', 'Beta email', {
    projectId: 1,
    sharing: 'email',
    sharedWith: 3,
    updatedAt: '2026-11-30T11:00:00.000Z',
  }),
  artifactRow('0b0f1d6e-1111-4a11-8a11-00000000000c', 'Gamma private', {
    projectId: 1,
    updatedAt: '2026-11-30T12:00:00.000Z',
  }),
  artifactRow('0b0f1d6e-1111-4a11-8a11-00000000000d', 'Delta public', {
    projectId: 2,
    sharing: 'public',
    updatedAt: '2026-11-30T09:00:00.000Z',
  }),
  artifactRow('0b0f1d6e-1111-4a11-8a11-00000000000e', 'Echo private', {
    projectId: 2,
    updatedAt: '2026-11-30T13:00:00.000Z',
  }),
];

const titlesShown = (): Array<string> =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getByRole('link', { name: /\S/ }))
    .map((link) => link.textContent);

test('Medium: the Sharing sort misses Public first or newest-first ties, the filter ANDs the picked values, or its counts ignore the chosen project', async () => {
  const user = userEvent.setup();
  const server = fakeProjectsServer({
    artifacts: rows,
    library: (library) => {
      const [first] = library.projects;
      if (first !== undefined) {
        library.projects.push({ ...first, id: 2, name: 'claude-v3' });
      }
    },
  });
  render(<ProjectsHarness transport={server.transport} entry="/artifacts" />);
  await screen.findByRole('link', { name: 'Alpha public' });
  expect(within(screen.getByRole('table')).getAllByText('Not shared')).toHaveLength(2);
  expect(within(screen.getByRole('table')).getByText(/^Email/).textContent).toContain('3');

  await user.click(screen.getByRole('button', { name: /^Sharing/ }));
  expect(titlesShown()).toEqual([
    'Alpha public',
    'Delta public',
    'Beta email',
    'Echo private',
    'Gamma private',
  ]);

  const sharing = screen.getByRole('group', { name: 'Sharing, pick any' });
  expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  await user.click(within(sharing).getByRole('button', { name: /^Public/ }));
  await user.click(within(sharing).getByRole('button', { name: /^Email/ }));
  expect(titlesShown()).toEqual(['Alpha public', 'Delta public', 'Beta email']);
  expect(within(sharing).getByRole('button', { name: /^Not shared/ }).textContent).toContain('2');

  await user.click(screen.getByRole('button', { name: /^claude-v3/ }));
  expect(titlesShown()).toEqual(['Delta public']);
  expect(within(sharing).getByRole('button', { name: /^Email/ }).textContent).toContain('0');

  await user.click(within(sharing).getByRole('button', { name: 'Clear' }));
  expect(titlesShown()).toEqual(['Delta public', 'Echo private']);
});
