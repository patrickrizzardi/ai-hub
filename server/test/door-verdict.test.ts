import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../database/models';
import { VERIFICATION_CATEGORIES } from '../modules/doorVerdict/verificationCategories';
import { startFakeGithub, git } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import {
  READY_CHECK,
  READY_DEFINITION_FILE,
  mainTipOf,
  manifestText,
  readyRepositoryFiles,
  routeRequiredChecks,
} from './readyProject';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The dry-run door verdict (modules/doorVerdict/) through its HTTP endpoints, against a real
 * database, a real hub repository holding the feature map, and a fake GitHub REST API. High tier for
 * the key (a verdict is per head SHA: a new push never inherits an old head's proof); Medium for the
 * flow.
 */

const OWNER = 'octo';
const SLUG = `${OWNER}/shop`;
const MAP = JSON.stringify([
  { id: 'cart', title: 'Cart', routes: ['/cart'], paths: ['client/src/cart/**'] },
]);

const manifestWith = (defines: Array<string> | undefined): string =>
  manifestText(
    Object.fromEntries(
      VERIFICATION_CATEGORIES.map((category) => [
        category.id,
        defines === undefined ? { check: READY_CHECK } : { check: READY_CHECK, defines },
      ]),
    ),
  );

let h: Harness;
let api: FakeGithub;
const world = { user: 0, stranger: 0, project: 0, repoDir: '', session: '' };

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url });
  world.user = await h.newUser();
  world.stranger = await h.newUser();
  await h.newGitToken(world.user);
  await h.fixtureRepo(OWNER, 'shop');
  const made = await h.newHubProject(world.user, 'Shop');
  world.project = made.id;
  const { default: Project } = await import('../database/models/Project');
  await Project.update({ githubUrl: `https://github.com/${SLUG}` }, { where: { id: made.id } });
  const { repoPath } = await import('../modules/worktrees/paths');
  world.repoDir = repoPath(made.id);
  routeRequiredChecks(api, SLUG, [READY_CHECK], { base: 'main', tip: mainTipOf(world.repoDir) });
  const account = await h.newAccount(world.user);
  const { default: Session } = await import('../database/models/Session');
  world.session = crypto.randomUUID();
  await Session.create({
    id: world.session,
    accountId: account,
    userId: world.user,
    agentId: null,
    projectId: made.id,
  });
});

afterAll(async () => {
  await h.stop();
  await api.stop();
});

const commit = async (files: Record<string, string>): Promise<string> => {
  await commitToBranch(world.repoDir, 'main', files);
  return git(world.repoDir, ['rev-parse', 'refs/heads/main']);
};

interface PullShape {
  number: number;
  sha: string;
  labels?: Array<string>;
  files: Array<{ filename: string; status?: string; previous_filename?: string }>;
  ci?: 'green' | 'red';
  unfinishedRuns?: number;
  title?: string;
  body?: string | null;
}

// GitHub's answers for one pull request at one head.
const routePull = (pull: PullShape): void => {
  api.route('GET', `/repos/${SLUG}/pulls/${pull.number}`, {
    body: {
      number: pull.number,
      title: pull.title ?? `Pull request ${pull.number}`,
      state: 'open',
      head: { ref: 'feature', sha: pull.sha },
      base: { ref: 'main' },
      labels: (pull.labels ?? []).map((name) => ({ name })),
      changed_files: pull.files.length,
      body: pull.body ?? null,
    },
  });
  api.route('GET', `/repos/${SLUG}/pulls/${pull.number}/files`, {
    body: pull.files.map((file) => ({ status: 'modified', ...file })),
  });
  api.route('GET', `/repos/${SLUG}/commits/${pull.sha}/check-runs`, {
    body: {
      check_runs: [
        {
          id: 1,
          name: 'ci',
          app: { slug: 'github-actions' },
          status: 'completed',
          conclusion: pull.ci === 'red' ? 'failure' : 'success',
        },
      ],
    },
  });
  api.route('GET', `/repos/${SLUG}/commits/${pull.sha}/status`, { body: { statuses: [] } });
  api.route('GET', `/repos/${SLUG}/actions/runs`, {
    body: {
      workflow_runs: Array.from({ length: pull.unfinishedRuns ?? 0 }, (_, index) => ({
        id: index + 1,
        status: 'in_progress',
      })),
    },
  });
};

const verdictOf = async (number: number) =>
  h.api(world.user, 'GET', `/api/v1/projects/${world.project}/pulls/${number}/door-verdict`);

const insertDrive = async (fields: {
  number: number | null;
  sha: string;
  routes: Array<string>;
  status?: string;
  kind?: 'script' | 'manual';
}): Promise<string> => {
  const finished = (fields.status ?? 'finished') !== 'open';
  const [row] = await sequelize.query<{ id: string }>(
    `INSERT INTO "browserDrives" ("userId", "sessionId", "projectId", "prNumber", "prHeadSha", "status", "endedAt", "routes", "kind")
     VALUES ($1, $2, $3, $4, $5, $6, ${finished ? 'now()' : 'NULL'}, $7::jsonb, $8) RETURNING "id"`,
    {
      type: QueryTypes.SELECT,
      bind: [
        world.user,
        world.session,
        world.project,
        fields.number,
        fields.sha,
        fields.status ?? 'finished',
        JSON.stringify(fields.routes.map((route) => ({ route, at: new Date().toISOString() }))),
        fields.kind ?? 'script',
      ],
    },
  );
  if (row === undefined) throw new Error('No drive id');
  return row.id;
};

describe('the door verdict of a pull request', () => {
  test("High: proof carried to a new head; a drive not finished or not of this pull request counted; a later push overwriting the earlier head's stored verdict; is keyed by head SHA: a new push needs its own drive, and the old head keeps its verdict", async () => {
    const first = await commit({
      'feature-map.json': MAP,
      ...readyRepositoryFiles(),
      'client/src/cart/Cart.vue': 'v1',
    });
    routePull({ number: 41, sha: first, files: [{ filename: 'client/src/cart/Cart.vue' }] });

    const undriven = await verdictOf(41);
    expect(undriven.status).toBe(200);
    expect(undriven.json).toMatchObject({ headSha: first, verdict: 'noProof', drives: [] });
    expect(undriven.json.reasons[0]).toMatchObject({
      kind: 'undrivenEntry',
      subjects: ['cart', 'client/src/cart/Cart.vue'],
    });

    await insertDrive({ number: 41, sha: first, routes: ['/cart?tab=1'], status: 'open' });
    await insertDrive({ number: 42, sha: first, routes: ['/cart'] });
    expect((await verdictOf(41)).json.verdict).toBe('noProof');

    const driveId = await insertDrive({ number: 41, sha: first, routes: ['/', '/cart?tab=1'] });
    const proven = await verdictOf(41);
    expect(proven.json).toMatchObject({ headSha: first, verdict: 'wouldAutoMerge', reasons: [] });
    expect(proven.json.drives).toHaveLength(1);
    expect(proven.json).toMatchObject({
      prTitle: 'Pull request 41',
      ci: { checks: [{ name: 'ci', verdict: 'pass' }], running: 0 },
      touchedEntries: [{ id: 'cart', title: 'Cart', fileCount: 1, drivenBy: [driveId] }],
    });
    expect(proven.json.drives[0]).toMatchObject({
      id: driveId,
      status: 'finished',
      sessionId: world.session,
      artifactId: null,
      routes: [{ route: '/' }, { route: '/cart?tab=1' }],
    });
    expect(Date.parse(proven.json.drives[0].startedAt)).toBeGreaterThan(0);
    expect(Date.parse(proven.json.drives[0].endedAt)).toBeGreaterThan(0);

    const second = await commit({ 'client/src/cart/Cart.vue': 'v2' });
    routePull({ number: 41, sha: second, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    const pushed = await verdictOf(41);
    expect(pushed.json).toMatchObject({ headSha: second, verdict: 'noProof' });

    const history = await h.api(
      world.user,
      'GET',
      `/api/v1/projects/${world.project}/pulls/41/door-verdicts`,
    );
    expect(
      history.json
        .map((row: { headSha: string; verdict: string }) => [row.headSha, row.verdict])
        .toSorted(),
    ).toEqual(
      [
        [first, 'wouldAutoMerge'],
        [second, 'noProof'],
      ].toSorted(),
    );
  });

  test('High: proof matched by commit counting a drive of an older head or of another pull request; a drive naming no pull request clears the pull request at its head and not at the next head, and a drive naming another pull request still does not count', async () => {
    const first = await commit({
      'feature-map.json': MAP,
      ...readyRepositoryFiles(),
      'client/src/cart/Cart.vue': 'by-commit-1',
    });
    routePull({ number: 71, sha: first, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    await insertDrive({ number: 72, sha: first, routes: ['/cart'] });
    expect((await verdictOf(71)).json.verdict).toBe('noProof');

    const unnamedId = await insertDrive({ number: null, sha: first, routes: ['/cart'] });
    const cleared = await verdictOf(71);
    expect(cleared.json.verdict).toBe('wouldAutoMerge');
    expect(cleared.json.drives).toMatchObject([{ id: unnamedId }]);

    const second = await commit({ 'client/src/cart/Cart.vue': 'by-commit-2' });
    routePull({ number: 71, sha: second, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    expect((await verdictOf(71)).json.verdict).toBe('noProof');
  });

  test('High: a drive made with the per-action tools counted as proof; shows noProof with the drive listed as manual and covering nothing, while the scripted drive of the same route clears it', async () => {
    const sha = await commit({
      'feature-map.json': MAP,
      ...readyRepositoryFiles(),
      'client/src/cart/Cart.vue': 'v9',
    });
    routePull({ number: 61, sha, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    const manualId = await insertDrive({ number: 61, sha, routes: ['/cart'], kind: 'manual' });
    const held = await verdictOf(61);
    expect(held.json.verdict).toBe('noProof');
    expect(held.json.drives).toMatchObject([{ id: manualId, kind: 'manual', status: 'finished' }]);
    expect(held.json.touchedEntries).toMatchObject([{ id: 'cart', drivenBy: [] }]);

    const scriptId = await insertDrive({ number: 61, sha, routes: ['/cart'], kind: 'script' });
    const cleared = await verdictOf(61);
    expect(cleared.json.verdict).toBe('wouldAutoMerge');
    expect(cleared.json.touchedEntries).toMatchObject([{ id: 'cart', drivenBy: [scriptId] }]);
  });

  test('High: an abandoned or failed drive counted as proof; touched entries missing from a needsChief verdict; lists abandoned and failed drives marked by status, and they cover nothing', async () => {
    const sha = await commit({ 'client/src/cart/Cart.vue': 'v7' });
    routePull({ number: 48, sha, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    const abandoned = await insertDrive({
      number: 48,
      sha,
      routes: ['/cart'],
      status: 'abandoned',
    });
    const failed = await insertDrive({ number: 48, sha, routes: ['/cart'], status: 'failed' });
    await insertDrive({ number: 48, sha, routes: ['/cart'], status: 'open' });
    const unproven = await verdictOf(48);
    expect(unproven.json.verdict).toBe('noProof');
    expect(
      unproven.json.drives.map((drive: { id: string; status: string }) => [drive.id, drive.status]),
    ).toEqual([
      [abandoned, 'abandoned'],
      [failed, 'failed'],
    ]);
    expect(unproven.json.touchedEntries).toEqual([
      { id: 'cart', title: 'Cart', fileCount: 1, drivenBy: [] },
    ]);
    expect(unproven.json.reasons[0].kind).toBe('undrivenEntry');
    const finished = await insertDrive({ number: 48, sha, routes: ['/cart'] });
    const proven = await verdictOf(48);
    expect(proven.json.verdict).toBe('wouldAutoMerge');
    expect(proven.json.drives).toHaveLength(3);
    expect(proven.json.touchedEntries[0].drivenBy).toEqual([finished]);
  });

  // The stored history carries the same extended view, and a needsChief verdict still shows what
  // it touches.
  test('door-verdicts returns the extended view, touched entries on needsChief too', async () => {
    const sha = await commit({ 'client/src/cart/Cart.vue': 'v8' });
    routePull({
      number: 49,
      sha,
      title: 'Cart and a migration',
      body: '## Summary\nCart totals.',
      files: [
        { filename: 'client/src/cart/Cart.vue' },
        { filename: 'client/src/cart/Totals.vue' },
        { filename: 'server/database/migrations/201-y.ts' },
      ],
    });
    const asked = await verdictOf(49);
    expect(asked.json.verdict).toBe('needsChief');
    const history = await h.api(
      world.user,
      'GET',
      `/api/v1/projects/${world.project}/pulls/49/door-verdicts`,
    );
    expect(history.json).toEqual([asked.json]);
    expect(history.json[0]).toMatchObject({
      prTitle: 'Cart and a migration',
      prBody: '## Summary\nCart totals.',
      changedFiles: [
        'client/src/cart/Cart.vue',
        'client/src/cart/Totals.vue',
        'server/database/migrations/201-y.ts',
      ],
      changedFileCount: 3,
      ci: { running: 0 },
      drives: [],
      touchedEntries: [{ id: 'cart', fileCount: 2, drivenBy: [] }],
    });
  });

  // Exit line 2: red CI is noProof even with every entry driven.
  test('red CI is noProof naming the failed check, and the view counts unfinished runs', async () => {
    const sha = await commit({ 'client/src/cart/Cart.vue': 'v3' });
    routePull({
      number: 43,
      sha,
      files: [{ filename: 'client/src/cart/Cart.vue' }],
      ci: 'red',
      unfinishedRuns: 2,
    });
    await insertDrive({ number: 43, sha, routes: ['/cart'] });
    const answer = await verdictOf(43);
    expect(answer.json.verdict).toBe('noProof');
    expect(answer.json.reasons[0].text).toBe('CI is red: ci');
    expect(answer.json.ci).toEqual({ checks: [{ name: 'ci', verdict: 'fail' }], running: 2 });
  });

  // Exit line 1: a door by path and by label is needsChief whatever else is true.
  test('a migration path, and a label alone, are needsChief', async () => {
    const sha = await commit({ 'client/src/cart/Cart.vue': 'v4' });
    routePull({
      number: 44,
      sha,
      files: [
        { filename: 'client/src/cart/Cart.vue' },
        { filename: 'server/database/migrations/200-x.ts' },
      ],
    });
    await insertDrive({ number: 44, sha, routes: ['/cart'] });
    const byPath = await verdictOf(44);
    expect(byPath.json.verdict).toBe('needsChief');
    expect(byPath.json.reasons[0].text).toContain('server/database/migrations/200-x.ts');

    routePull({
      number: 45,
      sha,
      labels: ['Money'],
      files: [{ filename: 'client/src/cart/Cart.vue' }],
    });
    expect((await verdictOf(45)).json.verdict).toBe('needsChief');
  });

  test('High: a pull request editing a file the manifest declares as defining a check weakening it and merging itself; needsChief naming the file', async () => {
    const sha = await commit({
      'feature-map.json': MAP,
      ...readyRepositoryFiles(),
      'client/src/cart/Cart.vue': 'check-definition-edit',
    });
    await insertDrive({ number: 51, sha, routes: ['/cart'] });
    routePull({
      number: 51,
      sha,
      files: [{ filename: 'client/src/cart/Cart.vue' }, { filename: READY_DEFINITION_FILE }],
    });
    const edited = await verdictOf(51);
    expect(edited.json.verdict).toBe('needsChief');
    expect(edited.json.reasons[0]).toMatchObject({
      kind: 'door',
      text: expect.stringContaining('check definition'),
      subjects: [READY_DEFINITION_FILE],
    });

    routePull({ number: 52, sha, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    await insertDrive({ number: 52, sha, routes: ['/cart'] });
    expect((await verdictOf(52)).json.verdict).toBe('wouldAutoMerge');
  });

  test.each([
    [
      'a manifest declaring no check-definition files',
      manifestWith(undefined),
      'check-definition files',
    ],
    [
      'a declaration matching no file in the repository',
      manifestWith(['ci/check-definiton.cfg']),
      'matching no file',
    ],
  ])(
    'High: %s reading ready, so a change to the real check file merges itself; notReady',
    async (_name, manifest, missing) => {
      const sha = await commit({
        'feature-map.json': MAP,
        ...readyRepositoryFiles(manifest),
        'client/src/cart/Cart.vue': `not-ready-${missing}`,
      });
      routePull({
        number: 53,
        sha,
        files: [{ filename: 'client/src/cart/Cart.vue' }, { filename: READY_DEFINITION_FILE }],
      });
      const answer = await verdictOf(53);
      expect(answer.json.verdict).toBe('notReady');
      expect(answer.json.reasons[0].text).toContain(missing);
    },
  );

  test('High: a head that predates the manifest on the base tip, with the named checks green on the head, read as not ready', async () => {
    const predating = await commit({
      'feature-map.json': MAP,
      'client/src/cart/Cart.vue': 'predates-the-manifest',
    });
    await commit({ ...readyRepositoryFiles(), 'docs/after.txt': 'the manifest landed' });
    await insertDrive({ number: 53, sha: predating, routes: ['/cart'] });
    routePull({ number: 53, sha: predating, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    expect((await verdictOf(53)).json).toMatchObject({
      headSha: predating,
      verdict: 'wouldAutoMerge',
    });
    routePull({
      number: 54,
      sha: predating,
      files: [{ filename: 'client/src/cart/Cart.vue' }, { filename: 'verification.json' }],
    });
    await insertDrive({ number: 54, sha: predating, routes: ['/cart'] });
    expect((await verdictOf(54)).json.verdict).toBe('needsChief');
  });

  test('High: a head that predates feature-map.json on the base tip, with its touched paths driven, read as notReady', async () => {
    const { default: Project } = await import('../database/models/Project');
    const other = await h.newHubProject(world.user, 'Late map');
    await Project.update({ githubUrl: `https://github.com/${SLUG}` }, { where: { id: other.id } });
    const { repoPath } = await import('../modules/worktrees/paths');
    const repoDir = repoPath(other.id);
    await commitToBranch(repoDir, 'main', {
      ...readyRepositoryFiles(),
      'client/src/cart/Cart.vue': 'predates-the-map',
    });
    const predating = await git(repoDir, ['rev-parse', 'refs/heads/main']);
    await commitToBranch(repoDir, 'main', { 'feature-map.json': MAP });
    routePull({ number: 48, sha: predating, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    routeRequiredChecks(api, SLUG, [READY_CHECK], {
      base: 'main',
      tip: await git(repoDir, ['rev-parse', 'refs/heads/main']),
    });
    const verdictAt = async () =>
      h.api(world.user, 'GET', `/api/v1/projects/${other.id}/pulls/48/door-verdict`);
    try {
      const undriven = await verdictAt();
      expect(undriven.json.verdict).toBe('noProof');
      expect(undriven.json.reasons[0]).toMatchObject({ kind: 'undrivenEntry' });
      await sequelize.query(
        `INSERT INTO "browserDrives" ("userId", "sessionId", "projectId", "prNumber", "prHeadSha", "status", "endedAt", "routes", "kind")
         VALUES ($1, $2, $3, 48, $4, 'finished', now(), $5::jsonb, 'script')`,
        {
          bind: [
            world.user,
            world.session,
            other.id,
            predating,
            JSON.stringify([{ route: '/cart', at: new Date().toISOString() }]),
          ],
        },
      );
      expect((await verdictAt()).json.verdict).toBe('wouldAutoMerge');
    } finally {
      routeRequiredChecks(api, SLUG, [READY_CHECK], {
        base: 'main',
        tip: mainTipOf(world.repoDir),
      });
    }
  });

  test('High: a repository mapping ui-proof with no feature-map.json read as a pass; notReady, naming the map', async () => {
    const { default: Project } = await import('../database/models/Project');
    const other = await h.newHubProject(world.user, 'No map');
    await Project.update({ githubUrl: `https://github.com/${SLUG}` }, { where: { id: other.id } });
    const { repoPath } = await import('../modules/worktrees/paths');
    await commitToBranch(repoPath(other.id), 'main', {
      ...readyRepositoryFiles(),
      'client/src/cart/Cart.vue': 'x',
    });
    const sha = await git(repoPath(other.id), ['rev-parse', 'refs/heads/main']);
    routePull({ number: 46, sha, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    routeRequiredChecks(api, SLUG, [READY_CHECK], { base: 'main', tip: sha });
    const answer = await h.api(
      world.user,
      'GET',
      `/api/v1/projects/${other.id}/pulls/46/door-verdict`,
    );
    routeRequiredChecks(api, SLUG, [READY_CHECK], { base: 'main', tip: mainTipOf(world.repoDir) });
    expect(answer.json.verdict).toBe('notReady');
    expect(answer.json.reasons[0]).toMatchObject({
      kind: 'notReady',
      subjects: ['feature map (feature-map.json)'],
    });
  });

  test.each([
    [
      'a ruleset alone',
      { protected: false },
      [
        {
          type: 'required_status_checks',
          parameters: { required_status_checks: [{ context: 'ci' }] },
        },
      ],
      'wouldAutoMerge',
    ],
    [
      'classic protection by checks entry',
      {
        protected: true,
        protection: {
          required_status_checks: {
            enforcement_level: 'everyone',
            contexts: [],
            checks: [{ context: 'ci' }],
          },
        },
      },
      [],
      'wouldAutoMerge',
    ],
    [
      'classic protection switched off',
      {
        protected: true,
        protection: {
          required_status_checks: { enforcement_level: 'off', contexts: ['ci'], checks: [] },
        },
      },
      [],
      'wouldAutoMerge',
    ],
    [
      'classic protection without required checks beside a ruleset requiring another check',
      { protected: true, protection: { enabled: true } },
      [
        {
          type: 'required_status_checks',
          parameters: { required_status_checks: [{ context: 'other' }] },
        },
      ],
      'noProof',
    ],
    [
      'a ruleset requiring some other check',
      { protected: false },
      [
        {
          type: 'required_status_checks',
          parameters: { required_status_checks: [{ context: 'other' }] },
        },
      ],
      'noProof',
    ],
  ])(
    'High: required checks read from %s misjudged, a project wrongly ready or wrongly refused',
    async (source, branch, rules, verdict) => {
      const sha = await commit({
        'feature-map.json': MAP,
        ...readyRepositoryFiles(),
        'client/src/cart/Cart.vue': `v-${source}`,
      });
      await insertDrive({ number: 50, sha, routes: ['/cart'] });
      routePull({ number: 50, sha, files: [{ filename: 'client/src/cart/Cart.vue' }] });
      api.route('GET', `/repos/${SLUG}/branches/main`, {
        body: { ...branch, commit: { sha: mainTipOf(world.repoDir)() } },
      });
      api.route('GET', `/repos/${SLUG}/rules/branches/main`, { body: rules });
      try {
        expect((await verdictOf(50)).json.verdict).toBe(verdict);
      } finally {
        routeRequiredChecks(api, SLUG, [READY_CHECK], {
          base: 'main',
          tip: mainTipOf(world.repoDir),
        });
      }
    },
  );

  test('High: a verdict stored for a head the pull request has already left; refuses and stores nothing when the head moves while it is read', async () => {
    const sha = await commit({ 'client/src/cart/Cart.vue': 'v5' });
    const moved = await commit({ 'client/src/cart/Cart.vue': 'v6' });
    routePull({ number: 47, sha, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    let reads = 0;
    api.route('GET', `/repos/${SLUG}/pulls/47`, () => {
      reads += 1;
      return {
        body: {
          number: 47,
          state: 'open',
          head: { ref: 'feature', sha: reads === 1 ? sha : moved },
          base: { ref: 'main' },
          labels: [],
          changed_files: 1,
        },
      };
    });
    expect((await verdictOf(47)).status).toBe(409);
    const stored = await h.api(
      world.user,
      'GET',
      `/api/v1/projects/${world.project}/pulls/47/door-verdicts`,
    );
    expect(stored.json).toEqual([]);
  });

  test('Medium: a rate-limited branch-protection read refuses the verdict and stores nothing, instead of a stored notReady "protection unreadable"', async () => {
    const sha = await commit({ 'client/src/cart/Cart.vue': 'v-rate-limited' });
    routePull({ number: 60, sha, files: [{ filename: 'client/src/cart/Cart.vue' }] });
    api.route('GET', `/repos/${SLUG}/branches/main`, {
      status: 403,
      body: { message: 'API rate limit exceeded' },
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4102444800' },
    });
    try {
      expect((await verdictOf(60)).status).toBe(502);
      const stored = await h.api(
        world.user,
        'GET',
        `/api/v1/projects/${world.project}/pulls/60/door-verdicts`,
      );
      expect(stored.json).toEqual([]);
    } finally {
      routeRequiredChecks(api, SLUG, [READY_CHECK], {
        base: 'main',
        tip: mainTipOf(world.repoDir),
      });
    }
  });

  test("High: one user reading or making verdicts through another user's project answers 404 on both endpoints", async () => {
    for (const path of ['door-verdict', 'door-verdicts']) {
      const answer = await h.api(
        world.stranger,
        'GET',
        `/api/v1/projects/${world.project}/pulls/41/${path}`,
      );
      expect(answer.status).toBe(404);
    }
  });
});
