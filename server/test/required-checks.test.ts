import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sequelize } from '../database/models';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';
import {
  mainTipOf,
  manifestText,
  READY_CHECK_MAPPING,
  READY_DEFINITION_FILE,
} from './readyProject';
import { VERIFICATION_CATEGORIES } from '../modules/doorVerdict/verificationCategories';
import { DEFAULT_GIT_APPROVALS } from '../../shared/validation/Project';

/*
 * Turning a project's manifest checks on as GitHub's required status checks (modules/requiredChecks/),
 * driven by the verdict sweep, against a real database and a fake GitHub REST API. High tier: the
 * hub writes to the owner's repository settings, so it must do so once per set of check names and
 * never again after GitHub refuses, and a refusal must cost the owner nothing (no Inbox item, no card).
 */

const SLUG = 'octo/orchard';

let h: Harness;
let api: FakeGithub;
const world = { user: 0, project: 0, repoDir: '' };

const manifestOf = (...checks: Array<string>): string =>
  manifestText(
    Object.fromEntries(
      VERIFICATION_CATEGORIES.map((category, index) => [
        category.id,
        { ...READY_CHECK_MAPPING, check: checks[index % checks.length] ?? 'ci' },
      ]),
    ),
  );

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url });
  world.user = await h.newUser();
  await h.newGitToken(world.user);
  await h.fixtureRepo('octo', 'orchard');
  const made = await h.newHubProject(world.user, 'Orchard');
  world.project = made.id;
  const { default: Project } = await import('../database/models/Project');
  await Project.update(
    {
      githubUrl: `https://github.com/${SLUG}`,
      gitApprovals: { ...DEFAULT_GIT_APPROVALS, merge: 'gated' },
    },
    { where: { id: made.id } },
  );
  const { repoPath } = await import('../modules/worktrees/paths');
  world.repoDir = repoPath(made.id);
});

afterAll(async () => {
  await h.stop();
  await api.stop();
});

const writes = (): Array<string> =>
  api.requests
    .filter((request) => request.method !== 'GET')
    .map((request) => `${request.method} ${request.path}`);

const routeManifest = async (...checks: Array<string>): Promise<void> => {
  await commitToBranch(world.repoDir, 'main', {
    'verification.json': manifestOf(...checks),
    [READY_DEFINITION_FILE]: `${checks.join(',')} ${Date.now()}\n`,
  });
  api.route('GET', `/repos/${SLUG}`, { body: { default_branch: 'main' } });
  api.route('GET', `/repos/${SLUG}/pulls`, { body: [] });
};

const attemptsOf = async (): Promise<Array<{ outcome: string; checkNames: Array<string> }>> =>
  (
    await sequelize.query(
      `SELECT "outcome", "checkNames" FROM "projectRequiredChecks" WHERE "projectId" = $1`,
      { bind: [world.project] },
    )
  )[0] as Array<{ outcome: string; checkNames: Array<string> }>;

const inboxAndCards = async (): Promise<Array<string>> => [
  ...(
    (await h.api(world.user, 'GET', '/api/v1/library-changes?status=pending')).json as Array<{
      kind: string;
    }>
  ).map((change) => change.kind),
  ...(
    (await h.api(world.user, 'GET', '/api/v1/board/waiting')).json as Array<{ title: string }>
  ).map((task) => task.title),
];

const { sweepVerdicts } = await import('../modules/doorVerdict/sweep');

describe('the hub turning the manifest checks on as GitHub required checks', () => {
  // Bug caught: the setter writing on every sweep pass, or not again when the manifest's check names
  // change, or reporting success without reading GitHub back.
  test('High: required checks written again every pass, or never again after the manifest names other checks', async () => {
    let ruleset: { id: number; body: { rules: Array<{ parameters: object }> } } | null = null;
    api.route('GET', `/repos/${SLUG}/rulesets?includes_parents=false`, () => ({
      body: ruleset === null ? [] : [{ id: ruleset.id, name: 'Required checks (AI Hub)' }],
    }));
    api.route('POST', `/repos/${SLUG}/rulesets`, (body) => {
      ruleset = { id: 7, body: body as never };
      return { status: 201, body: { id: 7 } };
    });
    api.route('PUT', `/repos/${SLUG}/rulesets/7`, (body) => {
      ruleset = { id: 7, body: body as never };
      return { body: { id: 7 } };
    });
    api.route('GET', `/repos/${SLUG}/branches/main`, () => ({
      body: { commit: { sha: mainTipOf(world.repoDir)() }, protected: false },
    }));
    api.route('GET', `/repos/${SLUG}/rules/branches/main`, () => ({
      body:
        ruleset === null
          ? []
          : [{ type: 'required_status_checks', parameters: ruleset.body.rules[0]?.parameters }],
    }));
    await routeManifest('ci', 'e2e');
    await sweepVerdicts();
    await sweepVerdicts();
    expect(writes()).toEqual([`POST /repos/${SLUG}/rulesets`]);
    expect(await attemptsOf()).toEqual([{ outcome: 'set', checkNames: ['ci', 'e2e'] }]);
    expect(await inboxAndCards()).toEqual([]);

    await routeManifest('ci', 'e2e', 'lint');
    await sweepVerdicts();
    expect(writes()).toEqual([`POST /repos/${SLUG}/rulesets`, `PUT /repos/${SLUG}/rulesets/7`]);
    expect((await attemptsOf())[0]?.checkNames).toEqual(['ci', 'e2e', 'lint']);
  });

  // Bug caught: a refusal by GitHub (a free private repository, no admin rights) retried on every
  // sweep pass, or turned into an Inbox item or a card for the owner.
  test('High: GitHub refusing the required checks retried on each pass, or filing an Inbox item or card', async () => {
    await sequelize.query(`DELETE FROM "projectRequiredChecks" WHERE "projectId" = $1`, {
      bind: [world.project],
    });
    const forbidden = { status: 403, body: { message: 'Upgrade to GitHub Pro to enable this' } };
    api.route('GET', `/repos/${SLUG}/rulesets?includes_parents=false`, forbidden);
    api.route('POST', `/repos/${SLUG}/rulesets`, forbidden);
    api.route('PUT', `/repos/${SLUG}/rulesets/7`, forbidden);
    api.route('GET', `/repos/${SLUG}/branches/main/protection`, {
      status: 404,
      body: { message: 'Branch not protected' },
    });
    api.route('PUT', `/repos/${SLUG}/branches/main/protection`, forbidden);
    await routeManifest('ci', 'e2e', 'lint');
    const before = writes().length;
    await sweepVerdicts();
    await sweepVerdicts();
    const attempted = writes().slice(before);
    expect(attempted).toEqual([`PUT /repos/${SLUG}/branches/main/protection`]);
    expect(await attemptsOf()).toEqual([{ outcome: 'refused', checkNames: ['ci', 'e2e', 'lint'] }]);
    expect(await inboxAndCards()).toEqual([]);
  });
});
