import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { check } from 'prettier';
import type { Options } from 'prettier';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';
import { HUB_PRETTIER_OPTIONS } from '../modules/rulesSync/repoFormat';
import { parseRuleFile, renderRuleFile } from '../modules/rulesSync/ruleFile';

/*
 * The rule files the hub writes into a project's repository pass that project's own Prettier check
 * (rulesSync/repoFormat.ts), and the sync stays quiet about formatting. High tier (data integrity:
 * the files go into a project's repository, and a formatting difference read as an edit rewrites
 * rules or opens pull requests for every project). Prettier is run for real over each written file;
 * nothing here imitates its quoting.
 */

let h: Harness;
let user = 0;

beforeAll(async () => {
  h = await startHarness();
  user = await h.newUser();
});

afterAll(async () => {
  await h.stop();
});

const modules = async () => {
  const { repoGit } = await import('../modules/git/repoGit');
  const { repoPath } = await import('../modules/worktrees/paths');
  const { withProjectLock } = await import('../modules/worktrees/lock');
  const { readRuleFiles } = await import('../modules/rulesSync/repoFiles');
  const { PUBLISH_FAILED_TITLE } = await import('../modules/rulesSync/conflicts');
  const { default: Rule } = await import('../database/models/Rules');
  const { default: Task } = await import('../database/models/Task');
  const { default: RuleSyncFile } = await import('../database/models/RuleSyncFile');
  const { default: Project } = await import('../database/models/Project');
  return {
    repoGit,
    repoPath,
    withProjectLock,
    readRuleFiles,
    PUBLISH_FAILED_TITLE,
    Rule,
    Task,
    RuleSyncFile,
    Project,
  };
};

// A project with no GitHub repository whose merges run at once, with `files` already on main.
const newProject = async (
  name: string,
  files: Record<string, string>,
): Promise<{ id: number; repo: string }> => {
  const m = await modules();
  const project = await h.newHubProject(user, name);
  const row = await m.Project.findByPk(project.id);
  await row?.update({ gitApprovals: { ...row.gitApprovals, merge: false } });
  const repo = m.repoPath(project.id);
  if (Object.keys(files).length > 0) await commitToBranch(repo, 'main', files);
  return { id: project.id, repo };
};

const mainFiles = async (project: { id: number; repo: string }): Promise<Map<string, unknown>> => {
  const m = await modules();
  await m.withProjectLock(project.id, async () => undefined);
  return m.readRuleFiles(
    project.repo,
    (await m.repoGit.tipOf(project.repo, 'refs/heads/main')) ?? '',
  );
};

// One sync pass of the project, as a fetch or refresh of it runs.
const refresh = async (project: { id: number }): Promise<void> => {
  const { repoProjectOf } = await import('../modules/worktrees/project');
  const { refreshShared } = await import('../modules/worktrees/shared');
  const m = await modules();
  const row = await repoProjectOf(user, project.id);
  await m.withProjectLock(project.id, async () => refreshShared(row));
};

const mainTipOf = async (project: { repo: string }): Promise<string | null> =>
  (await modules()).repoGit.tipOf(project.repo, 'refs/heads/main');

const textOf = (files: Map<string, unknown>, path: string): string => {
  const file = files.get(path) as { text?: string } | undefined;
  if (file?.text === undefined) throw new Error(`no file at ${path}`);
  return file.text;
};

const saveRule = async (projectId: number, name: string, content: string): Promise<number> => {
  const created = await h.api(user, 'POST', '/api/v1/rules', {
    name,
    description: 'Applies: when it\'s about the "rules" # here',
    content,
    trigger: { by: 'GLOB', globs: ['src/**/*.ts', '*.md', '!skip/**'] },
    projectId,
  });
  expect(created.status).toBe(201);
  return created.json.id as number;
};

// lists with `*` markers, `*emphasis*`, a table that needs padding and a fenced ts block with
// double quotes: what Prettier reflows in a markdown body
const BODY = [
  '## Steps',
  '',
  '* first item',
  '* second item',
  '',
  'Some *emphasis* and __strong__ text.',
  '',
  '| a | b |',
  '|--|--|',
  '| a long cell value | x |',
  '',
  '```ts',
  'const greeting = "hello"',
  '```',
].join('\n');

// What was saved (apostrophe, double quotes, a colon, `#`, globs with a leading `*` and `!`) reads back
// from the formatted file; the body is the formatter's to reflow.
const readsBackAsSaved = (text: string, path: string): void => {
  const parsed = parseRuleFile(text, path);
  if (!parsed.ok) throw new Error(parsed.reason);
  expect(parsed.fields.description).toBe(`Applies: when it's about the "rules" # here`);
  expect(parsed.fields.trigger).toEqual({
    by: 'GLOB',
    globs: ['src/**/*.ts', '*.md', '!skip/**'],
  });
};

const prettierPasses = async (text: string, path: string, options: Options): Promise<boolean> =>
  check(text, { ...options, filepath: path });

describe('the files the hub writes', () => {
  // Bug caught: rule files that fail the project's own `prettier --check` (the VPM Admin Client's CI
  // failed on a double-quoted description), or formatted by the hub's style instead of the project's.
  test('a repository whose config has singleQuote: true gets files that pass its check', async () => {
    const config = { singleQuote: true, semi: false };
    const project = await newProject('Configured', { '.prettierrc': JSON.stringify(config) });
    await saveRule(project.id, 'Configured Rule', BODY);
    const text = textOf(await mainFiles(project), '.claude/rules/configured-rule.md');
    expect(await prettierPasses(text, 'x.md', config)).toBe(true);
    readsBackAsSaved(text, '.claude/rules/configured-rule.md');
    expect(text).toContain(`description: 'Applies: when it''s about the "rules" # here'`);
    expect(text).toContain('- first item\n- second item');
    expect(text).toContain('_emphasis_ and **strong**');
    expect(text).toContain("const greeting = 'hello'\n");
    expect(text).toContain('| a                 | b   |');
  });

  // Bug caught: a repository with no Prettier config getting files in no style at all.
  test('a repository with no config gets the hub’s own: single quotes, semicolons', async () => {
    const project = await newProject('Unconfigured', {});
    await saveRule(project.id, 'Plain Rule', BODY);
    const text = textOf(await mainFiles(project), '.claude/rules/plain-rule.md');
    expect(await prettierPasses(text, 'x.md', HUB_PRETTIER_OPTIONS)).toBe(true);
    readsBackAsSaved(text, '.claude/rules/plain-rule.md');
    expect(text).toContain("const greeting = 'hello';\n");
    expect(text).toContain(`description: 'Applies: when it''s about the "rules" # here'`);
  });

  // Bug caught: a repository that runs Prettier with no config file (so its check uses Prettier's
  // defaults, double quotes) getting the hub's single quotes, which fail its own check.
  test('a repository with no config that lists prettier gets Prettier’s defaults', async () => {
    const project = await newProject('Defaults', {
      'package.json': JSON.stringify({ devDependencies: { prettier: '^3.0.0' } }),
      '.editorconfig': '[*]\nindent_style = space\n',
    });
    await saveRule(project.id, 'Defaults Rule', BODY);
    const text = textOf(await mainFiles(project), '.claude/rules/defaults-rule.md');
    expect(await prettierPasses(text, 'x.md', {})).toBe(true);
    expect(text).toContain('const greeting = "hello";\n');
    readsBackAsSaved(text, '.claude/rules/defaults-rule.md');
  });

  // Bug caught: only devDependencies read as "uses Prettier", so a project listing it in
  // dependencies got the hub's single quotes, which fail its own check.
  test('prettier listed in dependencies counts as using Prettier', async () => {
    const project = await newProject('Runtime dependency', {
      'package.json': JSON.stringify({ dependencies: { prettier: '^3.0.0' } }),
    });
    await saveRule(project.id, 'Runtime Rule', BODY);
    const text = textOf(await mainFiles(project), '.claude/rules/runtime-rule.md');
    expect(await prettierPasses(text, 'x.md', {})).toBe(true);
    expect(text).toContain('const greeting = "hello";\n');
  });

  // Bug caught: a repository that does not use Prettier (Rust, C++, ...) formatted by its
  // .editorconfig instead of the hub's standard.
  test('a repository that does not use Prettier gets the hub’s options whatever its .editorconfig says', async () => {
    const project = await newProject('No Prettier', {
      '.editorconfig': '[*]\nindent_style = tab\nmax_line_length = 40\nquote_type = double\n',
    });
    await saveRule(project.id, 'Foreign Rule', BODY);
    const text = textOf(await mainFiles(project), '.claude/rules/foreign-rule.md');
    expect(await prettierPasses(text, 'x.md', HUB_PRETTIER_OPTIONS)).toBe(true);
    expect(text).toContain("const greeting = 'hello';\n");
  });

  // Bug caught: the hub reformatting a file the project's .prettierignore says it does not format.
  test('a path in the repository’s .prettierignore is written unformatted', async () => {
    const project = await newProject('Ignored', {
      '.prettierrc': JSON.stringify({ singleQuote: true }),
      '.prettierignore': '.claude/rules/ignored-rule.md\n',
    });
    await saveRule(project.id, 'Ignored Rule', BODY);
    await saveRule(project.id, 'Formatted Rule', BODY);
    const files = await mainFiles(project);
    const globs = ['src/**/*.ts', '*.md', '!skip/**'];
    const unformatted = renderRuleFile({
      name: 'Ignored Rule',
      description: `Applies: when it's about the "rules" # here`,
      content: BODY,
      trigger: { by: 'GLOB', globs },
    });
    expect(textOf(files, '.claude/rules/ignored-rule.md')).toBe(unformatted);
    expect(textOf(files, '.claude/rules/formatted-rule.md')).toContain('- first item');
  });
});

describe('the sync and formatting', () => {
  // Bug caught: a formatted file read as a content edit (the hub's rule rewritten to the formatted
  // body), or the file written back unformatted: a commit or pull request for every rule.
  test('a rule whose body Prettier reflows is not imported again or rewritten by the next pass', async () => {
    const m = await modules();
    const project = await newProject('Quiet', {});
    const ruleId = await saveRule(project.id, 'Quiet Rule', BODY);
    await mainFiles(project);
    const tip = await mainTipOf(project);
    await m.withProjectLock(project.id, async () => undefined);
    const stored = await m.Rule.findByPk(ruleId);
    expect(stored?.content).toBe(BODY);
    expect(await mainTipOf(project)).toBe(tip);
    expect(await m.Task.count({ where: { userId: user, projectId: project.id } })).toBe(0);
  });

  // Bug caught: the VPM Admin Client's hand-fixed file (single-quoted description) read as different
  // from the rule: a conflict card, or a write back to double quotes.
  test('a hand-formatted file equals the rule it was imported as, and is left alone', async () => {
    const m = await modules();
    const file =
      "---\nname: Env Protocol\ndescription: 'Applies when it''s about env: variables'\n---\n\n## Env\n\n- one\n- two\n";
    const project = await newProject('Hand fixed', { '.claude/rules/env-protocol.md': file });
    await refresh(project);
    const rule = await m.Rule.findOne({ where: { projectId: project.id, name: 'Env Protocol' } });
    expect(rule?.description).toBe("Applies when it's about env: variables");
    // the same rule changed to read the same: still nothing is written
    const tip = await mainTipOf(project);
    await h.api(user, 'PUT', `/api/v1/rules/${rule?.id}`, {
      name: 'Env Protocol',
      description: "Applies when it's about env: variables",
      content: '## Env\n\n* one\n* two',
      trigger: { by: 'ALWAYS' },
      roleIds: [],
      projectId: project.id,
    });
    await refresh(project);
    expect(await mainTipOf(project)).toBe(tip);
    expect(textOf(await mainFiles(project), '.claude/rules/env-protocol.md')).toBe(file);
    expect(await m.Task.count({ where: { userId: user, projectId: project.id } })).toBe(0);
  });

  // Bug caught: records agreed before the formatting change hold the old text, so the first edit
  // after the change read as changed on both sides (a conflict card for every synced rule).
  test('an edit after the formatting change is exported, not a conflict', async () => {
    const m = await modules();
    const project = await newProject('Legacy', {});
    const ruleId = await saveRule(project.id, 'Legacy Rule', 'Old.');
    await mainFiles(project);
    const record = await m.RuleSyncFile.findOne({ where: { projectId: project.id } });
    expect(record?.syncedText).toContain(
      `description: 'Applies: when it''s about the "rules" # here'`,
    );
    // the text an earlier hub stored: double quotes
    const stored = record?.syncedText ?? '';
    await record?.update({
      syncedText: stored.replace(
        `description: 'Applies: when it''s about the "rules" # here'`,
        `description: "Applies: when it's about the \\"rules\\" # here"`,
      ),
    });
    const edited = await h.api(user, 'PUT', `/api/v1/rules/${ruleId}`, {
      name: 'Legacy Rule',
      description: `Applies: when it's about the "rules" # here`,
      content: 'New.',
      trigger: { by: 'GLOB', globs: ['src/**/*.ts', '*.md', '!skip/**'] },
      roleIds: [],
      projectId: project.id,
    });
    expect(edited.status).toBe(200);
    expect(textOf(await mainFiles(project), '.claude/rules/legacy-rule.md')).toContain('\nNew.\n');
    expect(await m.Task.count({ where: { userId: user, projectId: project.id } })).toBe(0);
  });
});

describe('a Prettier configuration the hub cannot use', () => {
  // Bug caught: the owner's fix of an unimportable file, saved before the answer compares files,
  // answering an error (the comparison threw on a refused Prettier setup) for a fix that was already
  // imported and whose card was closed.
  test('the owner’s fix is answered as not published yet, not as an error', async () => {
    const m = await modules();
    const long = `Too long ${'and more words '.repeat(22)}`.trim();
    const path = '.claude/rules/fixme.md';
    const project = await newProject('Fix refused', {
      [path]: `---\nname: fixme\ndescription: ${long}\n---\n\nBody.\n`,
    });
    await refresh(project);
    const record = await m.RuleSyncFile.findOne({ where: { projectId: project.id, path } });
    const taskId = record?.conflictTaskId;
    if (taskId === null || taskId === undefined) throw new Error('no card for the unfixable file');
    // the project's setup turns unusable after the card was filed
    await commitToBranch(project.repo, 'main', {
      'prettier.config.js': 'export default { singleQuote: true };',
    });
    const tip = await mainTipOf(project);
    const answer = await h.api(user, 'POST', `/api/v1/rule-sync/unimportable/${taskId}/fix`, {
      description: 'Short',
    });
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({
      ruleName: 'fixme',
      published: { kind: 'pending' },
      task: { id: taskId, status: 'done' },
    });
    expect(await m.Rule.count({ where: { projectId: project.id, name: 'fixme' } })).toBe(1);
    expect(await mainTipOf(project)).toBe(tip);
  });

  // Bug caught: the hub running a repository's configuration script, or falling back to its own
  // style behind the project's back.
  test.each([
    ['a script', 'prettier.config.js', 'export default { singleQuote: true };', 'is a script'],
    [
      'a shared configuration',
      'package.json',
      JSON.stringify({ prettier: '@org/prettier-config' }),
      'names a shared Prettier configuration',
    ],
    ['unreadable options', '.prettierrc', '{ not json', 'cannot be read'],
  ])('%s: nothing is written and the owner is told', async (_, configFile, content, said) => {
    const m = await modules();
    const project = await newProject('Refused', { [configFile]: content });
    const tip = await mainTipOf(project);
    await saveRule(project.id, `Refused ${configFile}`, 'Body.');
    await m.withProjectLock(project.id, async () => undefined);
    expect(await mainTipOf(project)).toBe(tip);
    // a first failed pass is only retried; the second, still failing, is told to the owner
    expect(await m.Task.count({ where: { userId: user, projectId: project.id } })).toBe(0);
    await refresh(project);
    expect(await mainTipOf(project)).toBe(tip);
    const cards = await m.Task.findAll({ where: { userId: user, projectId: project.id } });
    expect(cards.map((card) => card.title)).toEqual([m.PUBLISH_FAILED_TITLE]);
    expect(JSON.stringify(cards[0]?.notes)).toContain(said);
    expect(JSON.stringify(cards[0]?.notes)).toContain(`project ${project.id} (Refused)`);
  });

  // Bug caught: Prettier's config search walking up out of the scratch copy (a repository with no
  // config of its own, or getFileInfo's own resolve for the .prettierignore check) and importing a
  // prettier.config.js or .editorconfig found above it, in the temp folder, inside the hub.
  test('nothing above the scratch copy is loaded or run', async () => {
    const { mkdtemp, writeFile, readdir } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const planted = await mkdtemp(join(tmpdir(), 'planted-'));
    await writeFile(
      join(planted, 'prettier.config.js'),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(join(planted, 'ran'))}, '');\nexport default { semi: false };\n`,
    );
    await writeFile(join(planted, '.editorconfig'), 'root = true\n[*]\nindent_style = tab\n');
    const savedTmp = process.env['TMPDIR'];
    process.env['TMPDIR'] = planted;
    try {
      const unconfigured = await newProject('Walk up', {
        'package.json': JSON.stringify({ devDependencies: { prettier: '^3.0.0' } }),
      });
      await saveRule(unconfigured.id, 'Walk Rule', BODY);
      const ignoring = await newProject('Walk up ignore', {
        '.prettierrc': JSON.stringify({ singleQuote: true }),
        '.prettierignore': 'nothing-here.md\n',
      });
      await saveRule(ignoring.id, 'Ignore Walk Rule', BODY);
      const walked = textOf(await mainFiles(unconfigured), '.claude/rules/walk-rule.md');
      expect(walked).toContain('const greeting = "hello";\n');
      expect(await prettierPasses(walked, 'x.md', {})).toBe(true);
      const ignored = textOf(await mainFiles(ignoring), '.claude/rules/ignore-walk-rule.md');
      expect(ignored).toContain("const greeting = 'hello';\n");
      expect(await readdir(planted)).not.toContain('ran');
    } finally {
      if (savedTmp === undefined) delete process.env['TMPDIR'];
      else process.env['TMPDIR'] = savedTmp;
    }
  });

  // Bug caught: a plugin named by the repository loaded (its code run) or crashing a markdown format.
  test('plugins are dropped and the rest of the config applies', async () => {
    const project = await newProject('Plugins', {
      '.prettierrc': JSON.stringify({
        plugins: ['prettier-plugin-not-installed'],
        singleQuote: false,
      }),
    });
    await saveRule(project.id, 'Plugin Rule', BODY);
    const text = textOf(await mainFiles(project), '.claude/rules/plugin-rule.md');
    expect(await prettierPasses(text, 'x.md', { singleQuote: false })).toBe(true);
    expect(text).toContain('const greeting = "hello";');
  });

  // Bug caught: the nearest config not winning (a root config applied to a folder that has its own),
  // or a package.json "prettier" key ignored.
  test('the nearest config wins, and a package.json "prettier" key counts', async () => {
    const nearest = await newProject('Nearest', {
      '.prettierrc': JSON.stringify({ singleQuote: true }),
      '.claude/.prettierrc': JSON.stringify({ singleQuote: false }),
    });
    await saveRule(nearest.id, 'Near Rule', BODY);
    expect(textOf(await mainFiles(nearest), '.claude/rules/near-rule.md')).toContain(
      'const greeting = "hello";',
    );
    const inPackage = await newProject('In package', {
      'package.json': JSON.stringify({ name: 'x', prettier: { singleQuote: false } }),
    });
    await saveRule(inPackage.id, 'Package Rule', BODY);
    expect(textOf(await mainFiles(inPackage), '.claude/rules/package-rule.md')).toContain(
      'const greeting = "hello";',
    );
  });
});

describe('a failed pass is retried, and the owner is told only of a failure that stays', () => {
  const BIG_BODY = Array.from({ length: 400 }, () => BODY).join('\n\n');

  // Bug caught (shipped): a Prettier timeout on one pass kept refusing every later pass over the same
  // commit until the hub restarted or a new commit landed, so a loaded machine's one slow pass left
  // the project's rules unpublished for weeks. High tier (data integrity: rules never reach the
  // repository).
  test('High: a Prettier timeout on one pass over a commit publishes on the next pass over it', async () => {
    const m = await modules();
    const { overrideFormatTimeoutMs } = await import('../modules/rulesSync/repoFormat');
    const project = await newProject('Slow once', {});
    const tip = await mainTipOf(project);
    const restoreLimit = overrideFormatTimeoutMs(1);
    try {
      await saveRule(project.id, 'Slow Rule', BIG_BODY);
      await m.withProjectLock(project.id, async () => undefined);
    } finally {
      restoreLimit();
    }
    expect(await mainTipOf(project)).toBe(tip);
    await refresh(project);
    expect(await mainTipOf(project)).not.toBe(tip);
    expect(textOf(await mainFiles(project), '.claude/rules/slow-rule.md')).toContain(
      '- first item',
    );
  });

  // Bug caught: the owner's "cannot publish" card filed on a failure that was one bad moment, or left
  // open after the problem went away, or a project with no GitHub repository never retried because
  // nothing else touched it. Medium tier (the owner's Inbox).
  test('Medium: one failed pass files no card, the retry that fails too files one, a success closes it', async () => {
    const m = await modules();
    const { reconcileAll } = await import('../modules/worktrees/reconcile');
    const project = await newProject('Failing', { '.prettierrc': '{ not json' });
    await saveRule(project.id, 'Failing Rule', 'Body.');
    await m.withProjectLock(project.id, async () => undefined);
    const cardsOf = async () =>
      m.Task.findAll({
        where: { userId: user, projectId: project.id, title: m.PUBLISH_FAILED_TITLE },
      });
    expect(await cardsOf()).toEqual([]);
    // no other activity: the reconcile pass alone runs the retry
    await reconcileAll();
    const filed = await cardsOf();
    expect(filed.map((card) => card.status)).toEqual(['blocked']);
    await commitToBranch(project.repo, 'main', { '.prettierrc': '{}' });
    await reconcileAll();
    expect((await cardsOf()).map((card) => card.status)).toEqual(['done']);
    expect(textOf(await mainFiles(project), '.claude/rules/failing-rule.md')).toContain('Body.');
  });
});
