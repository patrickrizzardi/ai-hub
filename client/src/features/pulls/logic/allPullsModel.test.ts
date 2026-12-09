import { expect, test } from 'bun:test';

import type { Project } from '../../library/api/types';
import { chipLoadsOf, filterListed, scopeLineOf } from './allPullsModel';
import type { ProjectLoad } from './projectLoad';
import { loadOf } from './projectLoad';
import type { ListedPull } from './pullListModel';

const project = (id: number, name: string): Project => ({ id, name }) as Project;

const okLoad = (id: number, name: string, openCount: number): ProjectLoad => ({
  kind: 'ok',
  project: project(id, name),
  listed: Array.from({ length: openCount }, (_, index) => ({
    projectId: id,
    projectName: name,
    projectSlug: null,
    pull: {
      number: index + 1,
      title: `Pull ${index + 1}`,
      state: 'open',
      draft: false,
      updatedAt: '2026-12-09T10:00:00Z',
      endedAt: null,
      headSha: 'a'.repeat(40),
      htmlUrl: 'https://github.com/chief/x/pull/1',
      verdict: null,
      driveCount: 0,
      ruleSync: null,
    },
  })),
});

test('chips list loaded projects by open count, then those loading, then those that failed, and leave out a project with no GitHub repository', () => {
  const loads: Array<ProjectLoad> = [
    { kind: 'failed', project: project(1, 'Yinz Lang'), message: 'GitHub refused it' },
    okLoad(2, 'Kettle', 1),
    { kind: 'loading', project: project(3, 'Quillpad') },
    okLoad(4, 'AI Hub', 5),
    { kind: 'noGithub', project: project(5, 'Local') },
    okLoad(6, 'Fernway', 1),
  ];
  expect(chipLoadsOf(loads).map((load) => load.project.name)).toEqual([
    'AI Hub',
    'Fernway',
    'Kettle',
    'Quillpad',
    'Yinz Lang',
  ]);
});

test('a project is failed when its request fails or its answer says GitHub failed, loading until either arrives', () => {
  const shop = project(9, 'Shop');
  expect(loadOf(shop, { data: undefined, error: null, isError: false }).kind).toBe('loading');
  expect(
    loadOf(shop, { data: undefined, error: new Error('no answer') as never, isError: true }),
  ).toMatchObject({ kind: 'failed', message: 'no answer' });
  expect(
    loadOf(shop, {
      data: {
        projectId: 9,
        name: 'Shop',
        slug: 'chief/shop',
        state: 'failed',
        error: 'GitHub refused it: Bad Gateway',
        truncated: false,
        pulls: [],
      },
      error: null,
      isError: false,
    }),
  ).toMatchObject({ kind: 'failed', message: 'GitHub refused it: Bad Gateway' });
});

test('the project filter and the search both narrow the rows', () => {
  const rows: Array<ListedPull> = [
    ...(okLoad(1, 'Thrively', 2) as Extract<ProjectLoad, { kind: 'ok' }>).listed,
    ...(okLoad(2, 'Kettle', 2) as Extract<ProjectLoad, { kind: 'ok' }>).listed,
  ];
  expect(filterListed(rows, null, '')).toHaveLength(4);
  expect(filterListed(rows, 2, '')).toHaveLength(2);
  expect(filterListed(rows, 2, 'Pull 1')).toHaveLength(1);
});

test('the scope line names the project, the search and the projects still being read', () => {
  expect(scopeLineOf('open', null, '', [])).toBe(
    'Open pull requests across your projects, newest update first.',
  );
  expect(scopeLineOf('open', 'Thrively', 'streak', [])).toBe(
    'Open pull requests in Thrively matching “streak”, newest update first.',
  );
  expect(scopeLineOf('merged', null, '', ['Quillpad', 'Tallyho'])).toContain(
    'Still reading Quillpad and Tallyho from GitHub',
  );
});
