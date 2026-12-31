import type { AgentGroupProject } from '@shared/validation/Agent';
import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { Project } from '../api/types';
import { effectiveProjectCount } from '../logic/projectSections';
import { ProjectsTab } from './ProjectsTab';

afterEach(cleanup);

const stamp = '2026-01-01T00:00:00.000Z';
const project = (id: number, name: string, extra: Partial<Project> = {}): Project => ({
  id,
  accountId: null,
  name,
  description: '',
  githubUrl: null,
  workspacePath: `/srv/${name}`,
  gitApprovals: { ...DEFAULT_GIT_APPROVALS },
  status: 'ready',
  failure: null,
  pinPosition: null,
  createdAt: stamp,
  updatedAt: stamp,
  ...extra,
});

const projects = [
  project(1, 'ai-hub'),
  project(2, 'scheduler-worker'),
  project(3, 'homelab-dashboard'),
  project(4, 'dotfiles'),
  project(5, 'marketing-site'),
];
const viaEngineering = (...projectIds: Array<number>): Array<AgentGroupProject> =>
  projectIds.map((projectId) => ({ projectId, groupId: 7, groupName: 'Engineering' }));

const renderTab = (
  projectIds: Array<number>,
  groupProjects: Array<AgentGroupProject>,
  onToggle: (projectId: number, link: boolean) => void = () => undefined,
): void => {
  const tab: ReactElement = (
    <MemoryRouter>
      <TooltipProvider>
        <ProjectsTab
          projects={projects}
          projectIds={projectIds}
          groupProjects={groupProjects}
          onToggle={onToggle}
        />
      </TooltipProvider>
    </MemoryRouter>
  );
  render(tab);
};

const sectionOf = (heading: string): Array<string> => {
  const rows = within(screen.getByRole('table', { name: 'Projects' })).getAllByRole('row');
  const start = rows.findIndex((row) => row.textContent.startsWith(heading));
  const names: Array<string> = [];
  for (const row of rows.slice(start + 1)) {
    const box = within(row).queryByRole('checkbox');
    if (box === null) {
      break;
    }
    names.push(
      (box.getAttribute('aria-label') ?? '').replace(/^(Link|Unlink) /, '').split(',')[0] ?? '',
    );
  }
  return names;
};

// Medium tier (authorization view: why an agent may use a project). Catches: a group project shown
// as a box the owner can untick (it would only drop a direct link that does not exist), a project
// reached both ways listed as group-only (its direct link then could not be removed), a count that
// adds the two lists instead of counting each project once, and a missing way to the org chart.
test('the tab groups projects by why they are there, locks the group ones, and counts each once', async () => {
  const user = userEvent.setup({ delay: null });
  const toggled: Array<[number, boolean]> = [];
  // ai-hub and scheduler-worker come only through Engineering; homelab-dashboard both ways; dotfiles directly
  renderTab([3, 4], viaEngineering(1, 2, 3), (id, link) => toggled.push([id, link]));

  expect(sectionOf('Via Engineering')).toEqual(['ai-hub', 'scheduler-worker']);
  expect(sectionOf('Linked directly')).toEqual(['homelab-dashboard', 'dotfiles']);
  expect(sectionOf('Not linked')).toEqual(['marketing-site']);
  expect(screen.getByText('also via Engineering')).toBeTruthy();
  expect(
    screen.getByText(
      (_content, element) =>
        element?.tagName === 'P' &&
        element.textContent ===
          '4 linked: 3 via Engineering, 2 directly, 1 both · the agent can only be launched in these',
    ),
  ).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open in org chart' }).getAttribute('href')).toBe(
    '/org?group=7',
  );

  const locked = screen.getByRole('checkbox', { name: 'ai-hub, via Engineering' });
  expect(locked.getAttribute('aria-disabled')).toBe('true');
  await user.click(locked);
  expect(toggled).toEqual([]);

  // the both-ways project's own box removes only its direct link
  await user.click(screen.getByRole('checkbox', { name: 'Unlink homelab-dashboard' }));
  expect(toggled).toEqual([[3, false]]);
});

// High tier (pure counting that drives the tab count, the Linked chip and the summary). Catches: a
// project reached both ways counted twice, or an agent with no group projects changing its count.
test.each([
  { direct: [], group: [], count: 0 },
  { direct: [4], group: [], count: 1 },
  { direct: [], group: [1, 2], count: 2 },
  { direct: [3, 4], group: [1, 2, 3], count: 4 },
])('counts $count projects for direct $direct and group $group', ({ direct, group, count }) => {
  expect(effectiveProjectCount(direct, viaEngineering(...group))).toBe(count);
});
