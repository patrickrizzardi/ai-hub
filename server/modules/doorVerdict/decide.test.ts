import { describe, expect, test } from 'bun:test';
import { decideVerdict } from './decide';
import type { ChangedFile, ManifestFacts, VerdictFacts } from './decide';
import { VERIFICATION_CATEGORIES } from './verificationCategories';
import { parseManifest } from './manifest';
import { doorsOfLabel, doorsOfPath, isDataPath } from './doors';
import { parseFeatureMap, routeMatches } from './featureMap';
import type { FeatureEntry } from './featureMap';

/*
 * The door verdict's rules (decide.ts, doors.ts, featureMap.ts) as pure functions. High tier: the
 * verdict decides what Chief reviews, and a missed one-way door is a change he never saw.
 */

const file = (path: string, status: ChangedFile['status'] = 'modified'): ChangedFile => ({
  path,
  status,
  previousPath: null,
});

const cart: FeatureEntry = {
  id: 'cart',
  title: 'Cart',
  routes: ['/cart', '/cart/:itemId'],
  paths: ['client/src/cart/**'],
};
const settings: FeatureEntry = {
  id: 'settings',
  title: 'Settings',
  routes: ['/settings'],
  paths: ['client/src/settings/**'],
};

const green = { checks: [{ name: 'ci', verdict: 'pass' as const }], running: 0 };

// every category enforced by the one check 'ci', which the base branch requires
const readyManifest: ManifestFacts = {
  kind: 'ok',
  mappings: Object.fromEntries(
    VERIFICATION_CATEGORIES.map((category) => [category.id, { kind: 'check', check: 'ci' }]),
  ),
};

const facts = (
  over: Partial<VerdictFacts> & { files?: Array<ChangedFile> } = {},
): VerdictFacts => ({
  pull: {
    files: over.files ?? [file('client/src/cart/Cart.vue')],
    filesComplete: true,
    labels: [],
  },
  ci: green,
  map: { kind: 'ok', entries: [cart, settings] },
  manifest: readyManifest,
  protection: { kind: 'ok', required: ['ci'] },
  baseRef: 'main',
  visitedRoutes: ['/cart'],
  ...over,
});

describe('one-way doors by path', () => {
  // Bug caught (High: a one-way change that reaches auto-merge): a door path no pattern names.
  test.each([
    ['server/database/migrations/157-x.ts', 'migrations'],
    ['db/migrate/20260101_add.rb', 'migrations'],
    ['schema.prisma', 'migrations'],
    ['reports/export.sql', 'migrations'],
    ['server/modules/payments/charge.ts', 'money'],
    ['src/StripeWebhook.ts', 'money'],
    ['client/src/billing/Invoice.vue', 'money'],
    ['server/modules/auth/session.ts', 'auth'],
    ['src/login.ts', 'auth'],
    ['server/OAuthCallback.ts', 'auth'],
    ['server/modules/library/rolePermissions.ts', 'permissions'],
    ['src/policies/canEdit.ts', 'permissions'],
    ['Dockerfile', 'infra'],
    ['services/api/Dockerfile.prod', 'infra'],
    ['compose.yml', 'infra'],
    ['.github/workflows/ci.yml', 'infra'],
    ['infra/main.tf', 'infra'],
    ['.env.production', 'infra'],
    ['deploy/rollout.sh', 'infra'],
    ['marketing/launch/copy.md', 'marketing'],
    ['.claude/rules/testing.md', 'rules'],
    ['verification.json', 'verification'],
    ['.github/actions/setup/action.yml', 'infra'],
    ['.github/CODEOWNERS', 'infra'],
    ['.gitlab-ci.yml', 'infra'],
    ['.circleci/config.yml', 'infra'],
    ['azure-pipelines.yml', 'infra'],
    ['Jenkinsfile', 'infra'],
    ['config/prod.env', 'secrets'],
    ['deploy/server.pem', 'secrets'],
    ['.npmrc', 'secrets'],
    ['.sops.yaml', 'secrets'],
    ['.gitleaks.toml', 'secrets'],
    ['infra/iam.ts', 'secrets'],
    ['.releaserc.json', 'release'],
    ['.changeset/config.json', 'release'],
    ['.goreleaser.yaml', 'release'],
    ['scripts/publish.ts', 'release'],
    ['crates/core/release.config.toml', 'release'],
  ])('%s is a %s door', (path, door) => {
    expect(doorsOfPath(path)).toContain(door);
  });

  // Bug caught: a door word matched inside another word, sending every PR to Chief.
  test.each([
    'authors.md',
    'client/src/cart/Cart.vue',
    'docs/rolesanddreams.md',
    'src/payload.ts',
    '.github/ISSUE_TEMPLATE/bug.md',
    'src/migraine.ts',
  ])('%s is no door', (path) => {
    expect(doorsOfPath(path)).toEqual([]);
  });

  test.each([
    ['migration', 'migrations'],
    ['Money', 'money'],
    ['SECURITY', 'auth'],
    ['one-way-door', 'explicit'],
    ['needs-chief', 'explicit'],
    ['deletion', 'deletions'],
    ['ci', 'infra'],
    ['secrets', 'secrets'],
    ['release', 'release'],
  ])('the label %s opens the %s door', (label, door) => {
    expect(doorsOfLabel(label)).toContain(door);
  });

  test('a label that names no door opens none', () => {
    expect(doorsOfLabel('bug')).toEqual([]);
  });
});

describe('deletions', () => {
  // Bug caught: lost data (a deleted seed, fixture, backup or data file) read as an undoable change;
  // and the opposite, an ordinary deleted source file sending a PR to Chief.
  test.each([
    ['db/seeds/users.csv', true],
    ['server/test/fixtures/big.json', true],
    ['backups/2026.dump', true],
    ['data/store.sqlite', true],
    ['client/src/cart/Cart.vue', false],
    ['README.md', false],
  ])('deleting %s loses data: %p', (path, lost) => {
    expect(isDataPath(path)).toBe(lost);
  });

  test('a removed data file, and a rename away from one, are the deletions door; a removed source file is not', () => {
    const removedData = decideVerdict(facts({ files: [file('db/seeds/users.csv', 'removed')] }));
    expect(removedData.verdict).toBe('needsChief');
    expect(removedData.reasons[0]?.text).toContain('deletions');
    const renamedAway = decideVerdict(
      facts({
        files: [
          { path: 'archive/users.txt', status: 'renamed', previousPath: 'db/seeds/users.csv' },
        ],
      }),
    );
    expect(renamedAway.verdict).toBe('needsChief');
    const removedSource = decideVerdict(
      facts({ files: [file('client/src/cart/Old.vue', 'removed')] }),
    );
    expect(removedSource.verdict).toBe('wouldAutoMerge');
  });

  test('a rename away from a door path is that door', () => {
    const verdict = decideVerdict(
      facts({
        files: [
          {
            path: 'client/src/cart/Moved.ts',
            status: 'renamed',
            previousPath: 'server/modules/auth/session.ts',
          },
        ],
      }),
    );
    expect(verdict.verdict).toBe('needsChief');
  });
});

describe('the verdict', () => {
  // Exit line 2. Bug caught (High): "would auto-merge" without green CI and a drive of every touched
  // entry at this head.
  test('would auto-merge only when CI is green and every touched entry was driven', () => {
    expect(decideVerdict(facts())).toEqual({ verdict: 'wouldAutoMerge', reasons: [], missing: [] });
  });

  test.each([
    [
      'red CI',
      { ci: { checks: [{ name: 'test', verdict: 'fail' as const }], running: 0 } },
      'CI is red: test',
    ],
    [
      'pending CI',
      { ci: { checks: [{ name: 'test', verdict: 'pending' as const }], running: 0 } },
      'CI has not finished',
    ],
    [
      'unfinished workflow run',
      { ci: { checks: green.checks, running: 1 } },
      'CI has not finished',
    ],
    ['no checks at all', { ci: { checks: [], running: 0 } }, 'No CI check has passed'],
    [
      'only skipped checks',
      { ci: { checks: [{ name: 'a', verdict: 'skipped' as const }], running: 0 } },
      'No CI check has passed',
    ],
  ])('%s is noProof', (_name, over, reason) => {
    const decision = decideVerdict(facts(over));
    expect(decision.verdict).toBe('noProof');
    expect(decision.reasons.map((entry) => entry.text).join('\n')).toContain(reason);
  });

  test('one undriven entry is noProof and names the entry and its undriven paths', () => {
    const decision = decideVerdict(
      facts({
        files: [file('client/src/cart/Cart.vue'), file('client/src/settings/Page.vue')],
        visitedRoutes: ['/cart'],
      }),
    );
    expect(decision.verdict).toBe('noProof');
    expect(decision.reasons).toEqual([
      {
        kind: 'undrivenEntry',
        text: 'Feature settings (Settings) was not driven at this commit; undriven paths: client/src/settings/Page.vue',
        subjects: ['settings', 'client/src/settings/Page.vue'],
      },
    ]);
  });

  test('a changed file in no entry is noProof and names it', () => {
    const decision = decideVerdict(
      facts({ files: [file('client/src/cart/Cart.vue'), file('docs/notes.txt')] }),
    );
    expect(decision.verdict).toBe('noProof');
    expect(decision.reasons[0]).toMatchObject({
      kind: 'unmappedFile',
      subjects: ['docs/notes.txt'],
    });
  });

  // Bug caught (High): a project that declares ui-proof but has no readable feature map reaching
  // wouldAutoMerge, or a missing map filed as a readiness gap when it could not be read.
  test('ui-proof mapped with no feature map is not ready and a card item; an unreadable one is not ready and no card', () => {
    const missing = decideVerdict(facts({ map: { kind: 'missing' } }));
    expect(missing).toMatchObject({
      verdict: 'notReady',
      reasons: [{ kind: 'notReady', subjects: ['feature map (feature-map.json)'] }],
      missing: ['feature map (feature-map.json)'],
    });
    const unreadable = decideVerdict(facts({ map: { kind: 'unreadable', problem: 'bad json' } }));
    expect(unreadable).toMatchObject({
      verdict: 'needsChief',
      reasons: [{ kind: 'notReady', text: expect.stringContaining('bad json') }],
      missing: [],
    });
  });

  // Exit line 4. Bug caught (High): a project with no web UI forced to keep a feature map, or its
  // pull request left unproven by a map it does not need.
  test('a project that marks ui-proof n/a is ready with no feature map and needs no drive', () => {
    const manifest: ManifestFacts = {
      kind: 'ok',
      mappings: {
        ...readyManifest.mappings,
        'ui-proof': { kind: 'na', reason: 'a Rust crate, no UI' },
        'ui-exploration': { kind: 'na', reason: 'a Rust crate, no UI' },
      },
    };
    expect(decideVerdict(facts({ manifest, map: { kind: 'missing' }, visitedRoutes: [] }))).toEqual(
      { verdict: 'wouldAutoMerge', reasons: [], missing: [] },
    );
  });

  // Exit line 3. Bug caught (High): auto-merge in a project whose manifest or branch protection
  // does not back its checks; the card must name every missing item.
  test.each([
    [
      'no manifest',
      { manifest: { kind: 'missing' as const } },
      ['verification manifest (verification.json)'],
    ],
    [
      'an invalid manifest',
      { manifest: { kind: 'invalid' as const, problem: 'nope' } },
      ['valid verification manifest: nope'],
    ],
    [
      'no required status checks',
      { protection: { kind: 'ok' as const, required: [] } },
      ['required status checks on main'],
    ],
    [
      'a mapped check the base does not require',
      { protection: { kind: 'ok' as const, required: ['other'] } },
      ['required status checks on main for ci'],
    ],
  ])('%s is notReady, waiting on the project, not a review ask', (_name, over, missing) => {
    const decision = decideVerdict(facts(over));
    expect(decision).toMatchObject({ verdict: 'notReady', missing });
    expect(decision.reasons[0]?.kind).toBe('notReady');
  });

  test('a manifest that leaves categories out names every one of them, in the list order', () => {
    const {
      lint: _lint,
      tests: _tests,
      ...rest
    } = readyManifest.kind === 'ok' ? readyManifest.mappings : {};
    const decision = decideVerdict(facts({ manifest: { kind: 'ok', mappings: rest } }));
    expect(decision).toMatchObject({
      verdict: 'notReady',
      missing: ['manifest categories lint, tests'],
    });
  });

  // Bug caught (High): a token that cannot read branch protection leaving the project with a silent
  // needsChief and no card (Chief, 2026-12-10: such a project still gets its one card).
  test('a token that cannot read branch protection is notReady and names it for the card', () => {
    const decision = decideVerdict(
      facts({ protection: { kind: 'noPermission', problem: 'needs push access' } }),
    );
    expect(decision).toMatchObject({
      verdict: 'notReady',
      missing: ["can't read branch protection: the token lacks permission"],
    });
  });

  // Chief, 2026-12-10: a project that is not ready waits behind the project; a door PR is judged
  // once it is ready, except one that changes the manifest.
  test('not ready beats a door, except a pull request that changes the manifest', () => {
    const doorPath = file('server/database/migrations/9-x.ts');
    expect(
      decideVerdict(facts({ files: [doorPath], protection: { kind: 'ok', required: [] } })).verdict,
    ).toBe('notReady');
    expect(
      decideVerdict(
        facts({
          files: [doorPath, file('verification.json')],
          protection: { kind: 'ok', required: [] },
        }),
      ).verdict,
    ).toBe('needsChief');
  });

  test('an unreadable protection answer is needsChief and files no card', () => {
    const decision = decideVerdict(
      facts({ protection: { kind: 'unreadable', problem: 'needs push access' } }),
    );
    expect(decision).toMatchObject({ verdict: 'needsChief', missing: [] });
    expect(decision.reasons[0]?.text).toContain('needs push access');
  });

  // Bug caught (High): a pull request editing verification.json to declare its way to a merge; and
  // its head's manifest filing a card about a project whose base is fine.
  test('a pull request that changes the manifest is a one-way door and files no card', () => {
    const decision = decideVerdict(
      facts({
        files: [file('verification.json')],
        manifest: { kind: 'invalid', problem: 'edited' },
      }),
    );
    expect(decision.verdict).toBe('needsChief');
    expect(decision.reasons.some((reason) => reason.kind === 'door')).toBe(true);
    expect(decision.missing).toEqual([]);
  });

  test('a mapped check that did not pass on this head is noProof, naming it', () => {
    const manifest: ManifestFacts = {
      kind: 'ok',
      mappings: { ...readyManifest.mappings, lint: { kind: 'check', check: 'lint' } },
    };
    const decision = decideVerdict(
      facts({ manifest, protection: { kind: 'ok', required: ['ci', 'lint'] } }),
    );
    expect(decision).toMatchObject({ verdict: 'noProof', missing: [] });
    expect(decision.reasons[0]).toMatchObject({ kind: 'ci', subjects: ['lint'] });
  });

  test('a door wins over green CI, a driven entry and everything else', () => {
    const decision = decideVerdict(
      facts({
        files: [file('client/src/cart/Cart.vue'), file('server/database/migrations/9-x.ts')],
      }),
    );
    expect(decision.verdict).toBe('needsChief');
    expect(decision.reasons).toHaveLength(1);
  });

  // Bug caught (High): marketing copy, which Chief's merge approves, or a rules-sync change, which
  // stays with Chief, reaching auto-merge on green CI and a drive; one case each.
  test.each([
    ['marketing/', 'marketing/launch/copy.md', 'marketing'],
    ['.claude/rules/', '.claude/rules/testing.md', 'rules'],
  ])('a pull request touching %s is never wouldAutoMerge', (_folder, path, door) => {
    const decision = decideVerdict(
      facts({ files: [file('client/src/cart/Cart.vue'), file(path)] }),
    );
    expect(decision.verdict).toBe('needsChief');
    expect(decision.reasons[0]).toMatchObject({ kind: 'door', subjects: [path] });
    expect(decision.reasons[0]?.text).toContain(`(${door})`);
  });

  test('a changed-file list that is not the whole diff is needsChief', () => {
    const decision = decideVerdict({ ...facts(), pull: { ...facts().pull, filesComplete: false } });
    expect(decision.verdict).toBe('needsChief');
    expect(decision.reasons[0]?.kind).toBe('diff');
  });

  // Bug caught (High): a door that slips through when it sits among many ordinary files, or when
  // only its label gives it away; every generated pull request holding one is needsChief.
  test('property: any pull request holding a door path or door label is needsChief', () => {
    let seed = 20_261_208;
    const next = (limit: number): number => {
      seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      return seed % limit;
    };
    const ordinary = [
      'client/src/cart/Cart.vue',
      'client/src/settings/Page.vue',
      'docs/a.md',
      'src/util/list.ts',
      'README.md',
    ];
    const doorPaths = [
      'server/database/migrations/1-a.ts',
      'src/payments/pay.ts',
      'src/auth/login.ts',
      'Dockerfile',
      'src/rolePolicy.ts',
    ];
    const doorLabels = ['migration', 'money', 'auth', 'infra', 'permissions', 'one-way-door'];
    for (let round = 0; round < 500; round += 1) {
      const files = Array.from({ length: next(12) }, () =>
        file(ordinary[next(ordinary.length)] ?? ''),
      );
      const labels: Array<string> = [];
      if (next(2) === 0)
        files.splice(next(files.length + 1), 0, file(doorPaths[next(doorPaths.length)] ?? ''));
      else labels.push(doorLabels[next(doorLabels.length)] ?? '');
      const decision = decideVerdict({
        pull: { files, filesComplete: true, labels },
        ci: next(2) === 0 ? green : { checks: [], running: next(2) },
        map: { kind: 'ok', entries: [cart, settings] },
        manifest: readyManifest,
        protection: { kind: 'ok', required: ['ci'] },
        baseRef: 'main',
        visitedRoutes: next(2) === 0 ? ['/cart', '/settings'] : [],
      });
      expect(decision.verdict).toBe('needsChief');
    }
  });
});

describe('the feature map and its routes', () => {
  test.each([
    ['/cart', '/cart', true],
    ['/cart', '/cart/?utm=1#top', true],
    ['/cart/:itemId', '/cart/42', true],
    ['/cart/:itemId', '/cart', false],
    ['/cart/:itemId', '/cart/42/edit', false],
    ['/', '/?tab=2', true],
    ['/cart', '/carts', false],
  ])('route pattern %s against a visit to %s: %p', (pattern, visited, expected) => {
    expect(routeMatches(pattern, visited)).toBe(expected);
  });

  test('reads a list or an object of entries, and refuses duplicate ids and bad JSON, each by name', () => {
    const entries = [{ id: 'a', title: 'A', routes: ['/a'], paths: ['src/a/**'] }];
    expect(parseFeatureMap(JSON.stringify(entries))).toEqual({ ok: true, entries });
    expect(parseFeatureMap(JSON.stringify({ entries }))).toEqual({ ok: true, entries });
    const twice = parseFeatureMap(JSON.stringify([...entries, ...entries]));
    expect(twice).toMatchObject({ ok: false });
    expect(parseFeatureMap('{')).toEqual({
      ok: false,
      problem: 'feature-map.json is not valid JSON',
    });
    expect(parseFeatureMap('{"entries":[{"id":"a"}]}')).toMatchObject({ ok: false });
  });
});

describe('the verification manifest', () => {
  // Bug caught (High): a manifest that passes with a typo'd category, a blank reason or a bare
  // string, so a project reads ready without having said what enforces what.
  test.each([
    ['not JSON', '{', 'is not valid JSON'],
    ['an unknown category', '{"categories":{"vibes":{"check":"ci"}}}', 'unknown categories: vibes'],
    ['a blank n/a reason', '{"categories":{"lint":{"na":"  "}}}', 'is invalid at categories.lint'],
    ['a bare string', '{"categories":{"lint":"ci"}}', 'is invalid at categories.lint'],
    ['both keys', '{"categories":{"lint":{"check":"a","na":"b"}}}', 'is invalid'],
  ])('%s is refused by name', (_name, text, problem) => {
    const parsed = parseManifest(text);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? '' : parsed.problem).toContain(problem);
  });

  test('a check or an n/a with a reason is read', () => {
    expect(
      parseManifest('{"categories":{"lint":{"check":"ci / lint"},"ui-proof":{"na":"a crate"}}}'),
    ).toEqual({
      ok: true,
      mappings: {
        lint: { kind: 'check', check: 'ci / lint' },
        'ui-proof': { kind: 'na', reason: 'a crate' },
      },
    });
  });
});
