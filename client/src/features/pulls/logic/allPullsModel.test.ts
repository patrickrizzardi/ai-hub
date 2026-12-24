import { expect, test } from 'bun:test';

import type { Project } from '../../library/api/types';
import { chipLoadsOf, filterListed, railPullsOf, scopeLineOf } from './allPullsModel';
import type { ProjectLoad } from './projectLoad';
import { loadOf } from './projectLoad';
import type { ListedPull } from './pullListModel';

const project = (id: number, name: string): Project => ({ id, name }) as Project;

const okLoad = (id: number, name: string, openCount: number): ProjectLoad => ({
  kind: 'ok',
  project: project(id, name),
  closedTruncated: false,
  syncedAt: null,
  syncFailing: false,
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
      headRef: 'feature',
      baseRef: 'main',
      ci: {
        status: 'none',
        passed: 0,
        failed: 0,
        pending: 0,
        skipped: 0,
        headSha: '',
        failedChecks: [],
      },
      syncedAt: '2026-12-24T10:00:00.000Z',
      proof: null,
      holdReason: null,
      openedBy: null,
      verdict: null,
      driveCount: 0,
      ruleSync: null,
    },
  })),
});

test('High: a project with no GitHub repository chipped, or chips out of order: loaded projects by open count, then loading, then failed', () => {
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

test('High: a GitHub failure inside a 200 answer shown as an empty project, or a request failure shown as loading forever: failed when either fails, loading until an answer', () => {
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
        closedTruncated: false,
        syncedAt: '2026-12-24T10:00:00.000Z',
        syncFailing: false,
        pulls: [],
      },
      error: null,
      isError: false,
    }),
  ).toMatchObject({ kind: 'failed', message: 'GitHub refused it: Bad Gateway' });
});

test('High: the project filter or the search ignored: both narrow the rows', () => {
  const rows: Array<ListedPull> = [
    ...(okLoad(1, 'Thrively', 2) as Extract<ProjectLoad, { kind: 'ok' }>).listed,
    ...(okLoad(2, 'Kettle', 2) as Extract<ProjectLoad, { kind: 'ok' }>).listed,
  ];
  expect(filterListed(rows, null, '')).toHaveLength(4);
  expect(filterListed(rows, 2, '')).toHaveLength(2);
  expect(filterListed(rows, 2, 'Pull 1')).toHaveLength(1);
});

test('High: a scope line naming the wrong project, search or still-loading projects: it names all three', () => {
  expect(scopeLineOf('open', null, '', [])).toBe(
    'Open pull requests across your projects, newest update first.',
  );
  expect(scopeLineOf('open', 'Thrively', 'streak', [])).toBe(
    'Open pull requests in Thrively matching “streak”, newest update first.',
  );
  expect(scopeLineOf('merged', null, '', ['Quillpad', 'Tallyho'])).toContain(
    'Still reading Quillpad and Tallyho from GitHub',
  );
  expect(scopeLineOf('closed', null, '', ['Quillpad', 'Tallyho', 'Kettle'])).toContain(
    'Still reading Quillpad, Tallyho and Kettle from GitHub',
  );
});

test('High: the rail entry showing "0 open" before any project answered, or counting a failed project: no count until one answers, then the open count so far, loading until all answer', () => {
  const failed: ProjectLoad = { kind: 'failed', project: project(1, 'Yinz'), message: 'no' };
  const loading: ProjectLoad = { kind: 'loading', project: project(3, 'Quillpad') };
  expect(railPullsOf([loading, failed], false)).toEqual({
    selected: false,
    openCount: null,
    loading: true,
  });
  expect(railPullsOf([okLoad(2, 'Kettle', 3), loading, failed], true)).toEqual({
    selected: true,
    openCount: 3,
    loading: true,
  });
  expect(railPullsOf([okLoad(2, 'Kettle', 3), okLoad(4, 'Fernway', 2), failed], false)).toEqual({
    selected: false,
    openCount: 5,
    loading: false,
  });
});
