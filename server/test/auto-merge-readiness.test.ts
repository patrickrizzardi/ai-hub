import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { AutoMergeReadinessSchema } from '../../shared/validation/AutoMergeReadiness';
import type { AutoMergeReadiness } from '../../shared/validation/AutoMergeReadiness';
import { VERIFICATION_CATEGORIES } from '../modules/doorVerdict/verificationCategories';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { READY_CHECK_MAPPING, mainTipOf, manifestText, readyRepositoryFiles } from './readyProject';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

const SLUG = 'octo/ledger';
const FEATURE_MAP = JSON.stringify([
  { id: 'ledger', title: 'Ledger', routes: ['/ledger'], paths: ['client/src/ledger/**'] },
]);

let h: Harness;
let api: FakeGithub;
const world = { user: 0, project: 0, repoDir: '' };

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url });
  world.user = await h.newUser();
  await h.newGitToken(world.user);
  await h.fixtureRepo('octo', 'ledger');
  const made = await h.newHubProject(world.user, 'Ledger');
  world.project = made.id;
  const { default: Project } = await import('../database/models/Project');
  await Project.update({ githubUrl: `https://github.com/${SLUG}` }, { where: { id: made.id } });
  const { repoPath } = await import('../modules/worktrees/paths');
  world.repoDir = repoPath(made.id);
  const tip = mainTipOf(world.repoDir);
  api.route('GET', `/repos/${SLUG}`, { body: { default_branch: 'main' } });
  api.route('GET', `/repos/${SLUG}/branches/main`, () => ({ body: { commit: { sha: tip() } } }));
});

afterAll(async () => {
  await h.stop();
  await api.stop();
});

const readinessOfProject = async (): Promise<AutoMergeReadiness> =>
  v.parse(
    AutoMergeReadinessSchema,
    (await h.api(world.user, 'GET', `/api/v1/projects/${world.project}/auto-merge-readiness`)).json,
  );

describe('GET /projects/:id/auto-merge-readiness (Medium: the Git tab line says what is set up)', () => {
  test('a project on a ready default branch is ready, every kind covered by its check', async () => {
    await commitToBranch(world.repoDir, 'main', {
      ...readyRepositoryFiles(),
      'feature-map.json': FEATURE_MAP,
    });
    const view = await readinessOfProject();
    expect(view.state).toBe('ready');
    expect(view.baseRef).toBe('main');
    expect(view.kinds).toHaveLength(VERIFICATION_CATEGORIES.length);
    expect(view.kinds.every((kind) => kind.state === 'covered')).toBe(true);
  });

  test('a manifest that leaves kinds out is not ready and names each kind as missing', async () => {
    const mapped = VERIFICATION_CATEGORIES.filter(
      (category) => category.id !== 'property-tests' && category.id !== 'infra-validators',
    );
    await commitToBranch(
      world.repoDir,
      'main',
      readyRepositoryFiles(
        manifestText({
          ...Object.fromEntries(mapped.map((category) => [category.id, READY_CHECK_MAPPING])),
          'infra-validators': { na: 'No Dockerfile, compose or IaC' },
        }),
      ),
    );
    const view = await readinessOfProject();
    expect(view.state).toBe('notReady');
    expect(view.manifest).toMatchObject({
      state: 'found',
      namedKinds: VERIFICATION_CATEGORIES.length - 1,
    });
    expect(view.kinds.find((kind) => kind.id === 'infra-validators')).toMatchObject({
      state: 'na',
      reason: 'No Dockerfile, compose or IaC',
    });
    expect(view.kinds.find((kind) => kind.id === 'property-tests')?.state).toBe('missing');
  });

  test('a GitHub failure is cantJudge with its message, not an error response', async () => {
    api.route('GET', `/repos/${SLUG}`, { status: 502, body: { message: 'Bad gateway' } });
    const view = await readinessOfProject();
    expect(view.state).toBe('cantJudge');
    expect(view.problems.join(' ')).not.toBe('');
  });
});
