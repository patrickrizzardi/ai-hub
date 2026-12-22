import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { assertProperty } from '../../../shared/utils/assertProperty';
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

type OkManifest = Extract<ManifestFacts, { kind: 'ok' }>;

const readyManifest: OkManifest = {
  kind: 'ok',
  mappings: Object.fromEntries(
    VERIFICATION_CATEGORIES.map((category) => [
      category.id,
      { kind: 'check', check: 'ci', defines: [`checks/${category.id}.cfg`] },
    ]),
  ),
};

const readyHeadFiles: VerdictFacts['baseFiles'] = {
  kind: 'ok',
  paths: VERIFICATION_CATEGORIES.map((category) => `checks/${category.id}.cfg`),
  symlinks: [],
};

const facts = (
  over: Partial<VerdictFacts> & { files?: Array<ChangedFile> } = {},
): VerdictFacts => ({
  pull: {
    files: over.files ?? [file('client/src/cart/Cart.vue')],
    filesComplete: true,
    conflicted: false,
    labels: [],
  },
  ci: green,
  map: { kind: 'ok', entries: [cart, settings] },
  manifest: readyManifest,
  protection: { kind: 'ok', required: ['ci'] },
  baseFiles: readyHeadFiles,
  baseRef: 'main',
  visitedRoutes: ['/cart'],
  ...over,
});

describe('one-way doors by path', () => {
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
    ['docs/CODEOWNERS', 'infra'],
    ['.buildkite/pipeline.yml', 'infra'],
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
    ['release/notes.config', 'release'],
    ['.versionrc.json', 'release'],
    ['dist-workspace.toml', 'release'],
    ['crates/core/release.config.toml', 'release'],
    ['.github/workflows', 'infra'],
    ['.github/actions', 'infra'],
    ['.claude/rules', 'rules'],
    ['marketing', 'marketing'],
    ['.circleci', 'infra'],
  ])(
    'High: a one-way change reaching auto-merge when a door path no pattern names: %s is a %s door',
    (path, door) => {
      expect(doorsOfPath(path)).toContain(door);
    },
  );

  test.each([
    'authors.md',
    'client/src/cart/Cart.vue',
    'docs/rolesanddreams.md',
    'src/payload.ts',
    '.github/ISSUE_TEMPLATE/bug.md',
    'src/migraine.ts',
    'src/diamond.ts',
    'src/publisher.ts',
    'docs/unreleased.md',
    'crates/ynz-runtime/tests/string_release.rs',
    'crates/ynz-runtime/src/memory/release_pool.rs',
    'crates/ynz-runtime/src/release.rs',
    'crates/ynz-runtime/src/publish_queue.rs',
    'src/publish/Publisher.ts',
  ])(
    'High: a door word matched inside another word, sending every PR to Chief: %s is no door',
    (path) => {
      expect(doorsOfPath(path)).toEqual([]);
    },
  );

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
  test.each([
    ['db/seeds/users.csv', true],
    ['server/test/fixtures/big.json', true],
    ['backups/2026.dump', true],
    ['data/store.sqlite', true],
    ['client/src/cart/Cart.vue', false],
    ['README.md', false],
  ])(
    'High: lost data (a deleted seed, fixture, backup or data file) read as an undoable change; an ordinary deleted source file sending a PR to Chief; deleting %s loses data: %p',
    (path, lost) => {
      expect(isDataPath(path)).toBe(lost);
    },
  );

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
  test('High: would auto-merge without green CI or a drive of every touched entry at this head', () => {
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

  describe('Medium: a shared file is not a tour of every page that imports it', () => {
    const sharedFile = 'shared/validation/Cart.ts';
    const ownedCart: FeatureEntry = {
      ...cart,
      paths: [...cart.paths, sharedFile],
      own: ['client/src/cart/**'],
    };
    const ownedSettings: FeatureEntry = {
      ...settings,
      paths: [...settings.paths, sharedFile],
      own: ['client/src/settings/**'],
    };
    const decideFor = (paths: Array<string>, visitedRoutes: Array<string>) =>
      decideVerdict(
        facts({
          map: { kind: 'ok', entries: [ownedCart, ownedSettings] },
          files: paths.map((path) => file(path)),
          visitedRoutes,
        }),
      );

    test('a page whose own file changed must be driven; a page that only uses the shared file need not be', () => {
      const decision = decideFor([sharedFile, 'client/src/cart/Cart.vue'], []);
      expect(decision.reasons.map(({ subjects }) => subjects[0])).toEqual(['cart']);
      expect(decideFor([sharedFile, 'client/src/cart/Cart.vue'], ['/cart']).reasons).toEqual([]);
    });

    test('a shared-only change is proven by driving any one page that uses it', () => {
      const undriven = decideFor([sharedFile], []);
      expect(undriven.reasons).toHaveLength(1);
      expect(undriven.reasons[0]?.text).toContain('drive any one of: cart, settings');
      expect(decideFor([sharedFile], ['/settings']).reasons).toEqual([]);
    });
  });

  test('High: a server-only change held for proof because its file is in no feature-map entry', () => {
    const decision = decideVerdict(
      facts({ files: [file('client/src/cart/Cart.vue'), file('server/cart/total.ts')] }),
    );
    expect(decision.reasons.map(({ kind }) => kind)).toEqual([]);
    expect(decideVerdict(facts({ files: [file('server/cart/total.ts')] })).verdict).toBe(
      'wouldAutoMerge',
    );
  });

  test('High: a project mapping ui-proof with no feature map reaching wouldAutoMerge, or an unreadable map filed as a card item', () => {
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

  test('High: a project marking ui-proof n/a forced to keep a feature map or a drive it does not need', () => {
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

  test('High: a waived kind with every other kind green is wouldAutoMerge, and a waiver never stands in for CI', () => {
    const manifest: ManifestFacts = {
      kind: 'ok',
      mappings: { ...readyManifest.mappings, typecheck: { kind: 'waived', reason: 'no runner' } },
    };
    expect(decideVerdict(facts({ manifest }))).toEqual({
      verdict: 'wouldAutoMerge',
      reasons: [],
      missing: [],
    });
    const noCi = decideVerdict(facts({ manifest, ci: { checks: [], running: 0 } }));
    expect(noCi.verdict).toBe('noProof');
  });

  test('High: a pull request adding a waiver to verification.json is the verification one-way door', () => {
    const decision = decideVerdict(facts({ files: [file('verification.json')] }));
    expect(decision.verdict).toBe('needsChief');
    expect(decision.reasons).toContainEqual(
      expect.objectContaining({
        kind: 'door',
        text: expect.stringContaining('One-way door (verification)'),
      }),
    );
  });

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
  ])(
    'High: auto-merge with %s; it is notReady, a wait on the project and not a review ask',
    (_name, over, missing) => {
      const decision = decideVerdict(facts(over));
      expect(decision).toMatchObject({ verdict: 'notReady', missing });
      expect(decision.reasons[0]?.kind).toBe('notReady');
    },
  );

  test('High: a manifest that leaves categories out reading ready; the card names every one, in list order', () => {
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

  test.each([
    ['no required status checks', { kind: 'ok' as const, required: [] }],
    ['a token that cannot read branch protection', { kind: 'noPermission' as const, problem: 'x' }],
    ['a protection answer that failed to read', { kind: 'unreadable' as const, problem: 'x' }],
  ])(
    'High: a valid manifest with %s on the base branch blocking auto-merge, so a project without paid branch protection never merges',
    (_name, protection) => {
      expect(decideVerdict(facts({ protection }))).toEqual({
        verdict: 'wouldAutoMerge',
        reasons: [],
        missing: [],
      });
    },
  );

  test.each([
    ['missing', { checks: [{ name: 'lint', verdict: 'pass' as const }], running: 0 }],
    [
      'skipped',
      {
        checks: [
          { name: 'lint', verdict: 'pass' as const },
          { name: 'ci', verdict: 'skipped' as const },
        ],
        running: 0,
      },
    ],
    [
      'failing',
      {
        checks: [
          { name: 'lint', verdict: 'pass' as const },
          { name: 'ci', verdict: 'fail' as const },
        ],
        running: 0,
      },
    ],
    [
      'pending',
      {
        checks: [
          { name: 'lint', verdict: 'pass' as const },
          { name: 'ci', verdict: 'pending' as const },
        ],
        running: 0,
      },
    ],
  ])(
    'High: a head whose manifest-named check is %s auto-merging, with no branch protection to stop it',
    (_name, ci) => {
      const decision = decideVerdict(
        facts({ ci, protection: { kind: 'unreadable', problem: 'no protection here' } }),
      );
      expect(decision.verdict).toBe('noProof');
    },
  );

  test('High: a head with every manifest-named check green not merging, or a protected check that never reported merging', () => {
    const named = { kind: 'ok' as const, required: ['ci', 'e2e'] };
    const decision = decideVerdict(facts({ protection: named }));
    expect(decision.verdict).toBe('noProof');
    expect(decision.reasons.map((reason) => reason.subjects)).toContainEqual(['e2e']);
    const reported = decideVerdict(
      facts({
        protection: named,
        ci: {
          checks: [
            { name: 'ci', verdict: 'pass' },
            { name: 'e2e', verdict: 'skipped' },
          ],
          running: 0,
        },
      }),
    );
    expect(reported.verdict).toBe('wouldAutoMerge');
  });

  test('High: a door pull request in a project that is not ready filing review asks, except one that changes the manifest', () => {
    const doorPath = file('server/database/migrations/9-x.ts');
    const noManifest = { manifest: { kind: 'missing' as const } };
    expect(decideVerdict(facts({ files: [doorPath], ...noManifest })).verdict).toBe('notReady');
    expect(
      decideVerdict(facts({ files: [doorPath, file('verification.json')], ...noManifest })).verdict,
    ).toBe('needsChief');
  });

  test('High: a pull request editing verification.json declaring its way to a merge, or its head manifest filing a card', () => {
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

  test.each([
    ['an edit', [file('checks/lint.cfg')]],
    ['a deletion', [file('checks/lint.cfg', 'removed')]],
    [
      'a rename away',
      [{ path: 'old/lint.cfg', status: 'renamed' as const, previousPath: 'checks/lint.cfg' }],
    ],
  ])(
    'High: %s of a file the manifest declares as defining a check weakening it and still auto-merging; needsChief',
    (_name, files) => {
      const missingAtHead = { kind: 'ok' as const, paths: [], symlinks: [] };
      const decision = decideVerdict(facts({ files, baseFiles: missingAtHead }));
      expect(decision.verdict).toBe('needsChief');
      expect(decision.reasons).toContainEqual(
        expect.objectContaining({
          kind: 'door',
          text: expect.stringContaining('check definition: lint'),
        }),
      );
    },
  );

  test('High: a declared folder or glob covering a new file, in any case, auto-merging a new check script', () => {
    const manifest: OkManifest = {
      kind: 'ok',
      mappings: {
        ...readyManifest.mappings,
        lint: { kind: 'check', check: 'ci', defines: ['tools/**', 'Makefile'] },
      },
    };
    for (const path of ['tools/deep/new.sh', 'makefile']) {
      const decision = decideVerdict(
        facts({
          files: [file(path, 'added')],
          manifest,
          baseFiles: { kind: 'ok', paths: [path], symlinks: [] },
        }),
      );
      expect(decision.verdict).toBe('needsChief');
    }
  });

  test('High: a manifest mapping checks without declaring the files that define them reading ready; notReady naming each category', () => {
    const bare: OkManifest = {
      kind: 'ok',
      mappings: {
        ...readyManifest.mappings,
        lint: { kind: 'check', check: 'ci', defines: [] },
        format: { kind: 'check', check: 'ci', defines: [] },
      },
    };
    const decision = decideVerdict(facts({ manifest: bare }));
    expect(decision.verdict).toBe('notReady');
    expect(decision.missing).toEqual([expect.stringContaining('categories format, lint')]);
  });

  test('High: a declaration with a typo matching no file leaving the real file undeclared; notReady naming it', () => {
    const decision = decideVerdict(
      facts({ baseFiles: { kind: 'ok', paths: ['checks/lint.cfg'], symlinks: [] } }),
    );
    expect(decision.verdict).toBe('notReady');
    expect(decision.missing[0]).toContain('format: checks/format.cfg');
    expect(decision.missing[0]).not.toContain('lint: checks/lint.cfg');
  });

  test.each([
    ['a declared file', 'checks/lint.cfg', ['checks/**']],
    ['a file under a declared folder', 'tools/lint/run.sh', ['tools/lint/**']],
  ])(
    'High: %s being a symlink, so editing its undeclared target weakens the check and auto-merges; notReady naming it',
    (_name, symlink, extraPaths) => {
      const manifest: OkManifest = {
        kind: 'ok',
        mappings: {
          ...readyManifest.mappings,
          lint: { kind: 'check', check: 'ci', defines: extraPaths },
        },
      };
      const decision = decideVerdict(
        facts({
          manifest,
          baseFiles: {
            kind: 'ok',
            paths: [...(readyHeadFiles.kind === 'ok' ? readyHeadFiles.paths : []), symlink],
            symlinks: [symlink],
          },
        }),
      );
      expect(decision.verdict).toBe('notReady');
      expect(decision.missing).toEqual([expect.stringContaining(`lint: ${symlink}`)]);
    },
  );

  test('High: a file list cut short passing as proof that every declaration matches; not read as ready', () => {
    const decision = decideVerdict(
      facts({ baseFiles: { kind: 'unreadable', problem: 'the file list is too long' } }),
    );
    expect(decision.verdict).toBe('needsChief');
    expect(decision.reasons).toContainEqual(
      expect.objectContaining({ kind: 'notReady', text: expect.stringContaining('too long') }),
    );
  });

  test('High: a mapped check that did not pass on this head reaching wouldAutoMerge', () => {
    const manifest: ManifestFacts = {
      kind: 'ok',
      mappings: {
        ...readyManifest.mappings,
        lint: { kind: 'check', check: 'lint', defines: ['checks/lint.cfg'] },
      },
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

  test.each([
    ['marketing/', 'marketing/launch/copy.md', 'marketing'],
    ['.claude/rules/', '.claude/rules/testing.md', 'rules'],
  ])(
    'High: a pull request touching %s (marketing copy, rule sync: Chief) reaching auto-merge on green CI and a drive',
    (_folder, path, door) => {
      const decision = decideVerdict(
        facts({ files: [file('client/src/cart/Cart.vue'), file(path)] }),
      );
      expect(decision.verdict).toBe('needsChief');
      expect(decision.reasons[0]).toMatchObject({ kind: 'door', subjects: [path] });
      expect(decision.reasons[0]?.text).toContain(`(${door})`);
    },
  );

  test('High: a conflicted pull request that changes a one-way door is noProof naming the conflict, not needsChief for the owner', () => {
    const decision = decideVerdict({
      ...facts({ files: [file('db/migrations/20261212_add.sql')] }),
      pull: { ...facts().pull, files: [file('db/migrations/20261212_add.sql')], conflicted: true },
    });
    expect(decision.verdict).toBe('noProof');
    expect(decision.reasons.map(({ kind }) => kind)).toEqual(['conflict']);
  });

  test('a changed-file list that is not the whole diff is needsChief', () => {
    const decision = decideVerdict({ ...facts(), pull: { ...facts().pull, filesComplete: false } });
    expect(decision.verdict).toBe('needsChief');
    expect(decision.reasons[0]?.kind).toBe('diff');
  });

  test('High: a door that slips through among many ordinary files or by label alone, with any CI or drive state', () => {
    const ordinaryFile = fc
      .constantFrom(
        'client/src/cart/Cart.vue',
        'client/src/settings/Page.vue',
        'docs/a.md',
        'src/util/list.ts',
        'README.md',
      )
      .map((path) => file(path));
    const doorFile = fc
      .constantFrom(
        'server/database/migrations/1-a.ts',
        'src/payments/pay.ts',
        'src/auth/login.ts',
        'Dockerfile',
        'src/rolePolicy.ts',
      )
      .map((path) => file(path));
    const doorLabel = fc.constantFrom(
      'migration',
      'money',
      'auth',
      'infra',
      'permissions',
      'one-way-door',
    );
    const pullWithDoor = fc.oneof(
      fc
        .tuple(fc.array(ordinaryFile, { maxLength: 11 }), doorFile, fc.nat(11))
        .map(([ordinary, door, at]) => ({
          files: ordinary.toSpliced(Math.min(at, ordinary.length), 0, door),
          labels: [] as Array<string>,
        })),
      fc
        .tuple(fc.array(ordinaryFile, { maxLength: 11 }), doorLabel)
        .map(([files, label]) => ({ files, labels: [label] })),
    );
    const ciState = fc.oneof(
      fc.constant(green),
      fc.constantFrom(0, 1).map((running) => ({ checks: [], running })),
    );
    assertProperty(
      fc.property(
        pullWithDoor,
        ciState,
        fc.constantFrom(['/cart', '/settings'], []),
        ({ files, labels }, ci, visitedRoutes) => {
          const decision = decideVerdict({
            pull: { files, filesComplete: true, conflicted: false, labels },
            ci,
            map: { kind: 'ok', entries: [cart, settings] },
            manifest: readyManifest,
            protection: { kind: 'ok', required: ['ci'] },
            baseFiles: readyHeadFiles,
            baseRef: 'main',
            visitedRoutes,
          });
          return decision.verdict === 'needsChief';
        },
      ),
    );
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
  test.each([
    ['an absolute path', '"/etc/lint"'],
    ['a parent segment', '"../lint"'],
    ['a blank entry', '"  "'],
  ])(
    'High: a declaration with %s reading as a path inside the repository; refused by name',
    (_name, entry) => {
      const parsed = parseManifest(`{"categories":{"lint":{"check":"ci","defines":[${entry}]}}}`);
      expect(parsed.ok ? '' : parsed.problem).toContain('categories.lint');
    },
  );

  test('a declared folder and a leading ./ are normalised, duplicates dropped', () => {
    const parsed = parseManifest(
      '{"categories":{"lint":{"check":"ci","defines":["./scripts/","a.cfg","a.cfg"]}}}',
    );
    expect(parsed).toEqual({
      ok: true,
      mappings: { lint: { kind: 'check', check: 'ci', defines: ['scripts/**', 'a.cfg'] } },
    });
  });

  test.each([
    ['not JSON', '{', 'is not valid JSON'],
    ['an unknown category', '{"categories":{"vibes":{"check":"ci"}}}', 'unknown categories: vibes'],
    ['a blank n/a reason', '{"categories":{"lint":{"na":"  "}}}', 'is invalid at categories.lint'],
    ['a bare string', '{"categories":{"lint":"ci"}}', 'is invalid at categories.lint'],
    ['both keys', '{"categories":{"lint":{"check":"a","na":"b"}}}', 'is invalid'],
  ])(
    'High: a manifest with %s reads ready without saying what enforces what; refused by name',
    (_name, text, problem) => {
      const parsed = parseManifest(text);
      expect(parsed.ok).toBe(false);
      expect(parsed.ok ? '' : parsed.problem).toContain(problem);
    },
  );

  test.each([
    ['an empty reason', '""'],
    ['a blank reason', '"   "'],
    ['a number', '1'],
    ['null', 'null'],
    ['an object', '{"why":"x"}'],
    ['an extra key', '"x","check":"ci"'],
  ])(
    'High: a waiver with %s is refused naming the kind, never read as satisfied',
    (_name, value) => {
      const parsed = parseManifest(`{"categories":{"typecheck":{"waived":${value}}}}`);
      expect(parsed.ok).toBe(false);
      expect(parsed.ok ? '' : parsed.problem).toContain('categories.typecheck');
      expect(parsed.ok ? '' : parsed.problem).toContain('waived');
    },
  );

  test('High: a waiver is read as its own kind, never as n/a', () => {
    expect(parseManifest('{"categories":{"typecheck":{"waived":"no Windows runner"}}}')).toEqual({
      ok: true,
      mappings: { typecheck: { kind: 'waived', reason: 'no Windows runner' } },
    });
  });

  test('High: a manifest check or an n/a with a reason is read as written', () => {
    expect(
      parseManifest('{"categories":{"lint":{"check":"ci / lint"},"ui-proof":{"na":"a crate"}}}'),
    ).toEqual({
      ok: true,
      mappings: {
        lint: { kind: 'check', check: 'ci / lint', defines: [] },
        'ui-proof': { kind: 'na', reason: 'a crate' },
      },
    });
  });
});
