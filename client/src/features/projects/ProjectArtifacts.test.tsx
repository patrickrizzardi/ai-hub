import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import { artifactFrame, artifactRow } from '../artifacts/testRows';
import { fakeProjectsServer, ProjectsHarness } from './testServer';

afterEach(cleanup);

const hubIds = {
  rail: '0b0f1d6e-1111-4a11-8a11-000000000001',
  pricing: '0b0f1d6e-1111-4a11-8a11-000000000002',
  other: '0b0f1d6e-1111-4a11-8a11-000000000003',
  loose: '0b0f1d6e-1111-4a11-8a11-000000000004',
  live: '0b0f1d6e-1111-4a11-8a11-000000000005',
  liveElsewhere: '0b0f1d6e-1111-4a11-8a11-000000000006',
};

const seeded = [
  artifactRow(hubIds.rail, 'Rail redesign', { projectId: 1 }),
  artifactRow(hubIds.pricing, 'Pricing page', {
    projectId: 1,
    kinds: ['markdown'],
    updatedAt: '2026-11-30T11:00:00.000Z',
  }),
  artifactRow(hubIds.other, 'Other project mockup', { projectId: 2 }),
  artifactRow(hubIds.loose, 'No project notes', { projectId: null }),
];

// Medium tier (the Projects page's Artifacts tab). Catches: the tab asking for every artifact and
// showing another project's or a project-less one; a count on the tab that disagrees with the list;
// a pushed artifact of this project that does not appear, or one of another project that does.
test("the Artifacts tab lists only that project's artifacts and takes a live one of the project", async () => {
  const server = fakeProjectsServer({
    artifacts: seeded,
    library: (library) => {
      const [first] = library.projects;
      if (first !== undefined) {
        library.projects.push({ ...first, id: 2, name: 'claude-v3' });
      }
    },
  });
  render(<ProjectsHarness transport={server.transport} entry="/projects/1/artifacts" />);
  await server.openSockets();

  await screen.findByRole('link', { name: 'Rail redesign' });
  expect(screen.getByRole('link', { name: 'Pricing page' })).toBeTruthy();
  expect(screen.queryByText('Other project mockup')).toBeNull();
  expect(screen.queryByText('No project notes')).toBeNull();
  const tab = screen.getByRole('tab', { name: /^Artifacts/ });
  expect(within(tab).getByText('2')).toBeTruthy();

  await server.pushFrame(
    artifactFrame(artifactRow(hubIds.live, 'Settings dialog', { projectId: 1 })),
  );
  await screen.findByRole('link', { name: 'Settings dialog' });
  await server.pushFrame(
    artifactFrame(artifactRow(hubIds.liveElsewhere, 'Elsewhere page', { projectId: 2 })),
  );
  expect(screen.queryByText('Elsewhere page')).toBeNull();
  expect(within(screen.getByRole('tab', { name: /^Artifacts/ })).getByText('3')).toBeTruthy();
});

// Medium tier. Catches: the Project column (every row there is that project) showing on the tab, or
// the prop that hides it also hiding the column on the Artifacts page.
test('the Project column is absent on the project tab and present on the Artifacts page', async () => {
  const server = fakeProjectsServer({ artifacts: seeded });
  const tab = render(
    <ProjectsHarness transport={server.transport} entry="/projects/1/artifacts" />,
  );
  await screen.findByRole('link', { name: 'Rail redesign' });
  expect(screen.queryByRole('columnheader', { name: /^Project/ })).toBeNull();
  expect(screen.getByRole('columnheader', { name: /^Made by/ })).toBeTruthy();
  tab.unmount();

  render(<ProjectsHarness transport={server.transport} entry="/artifacts" />);
  await screen.findByRole('link', { name: 'Rail redesign' });
  expect(screen.getByRole('columnheader', { name: /^Project/ })).toBeTruthy();
});
