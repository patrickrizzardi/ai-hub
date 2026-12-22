import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HubToolName } from '../../shared/validation/Claude';
import type { startTurn } from '../modules/claude/execute';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import { commitToBranch } from './harness';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { storeConversationMarker } from './storingTranscript';

/*
 * The tools that read git for an agent (git_log with bodies, git_show, git_read), called through the
 * handler a run is served, bound to a real session of a real project in a real database, its git
 * run on its real hub repository (a project with no GitHub repository, so no network is needed).
 * Medium tier: reads of a repository; the refusals of a ref the agent names are the High part, since
 * a ref is untrusted input that must never reach git as an option.
 */

const holds: Array<() => void> = [];

const runner: typeof startTurn = () => {
  const ended = Promise.withResolvers<boolean>();
  holds.push(() => {
    ended.resolve(true);
  });
  const done = ended.promise.then((cancelled) => ({
    blocks: [],
    resultUuid: crypto.randomUUID(),
    isError: false,
    terminalReason: null,
    failure: null,
    turnUsd: 0,
    totalUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    durationMs: 0,
    stalled: false,
    contextUsed: null,
    contextMax: 200_000,
    undelivered: [],
    systemPrompt: [],
    contextNudgeTokens: 0,
    contextNudged: false,
    cancelled,
  }));
  return {
    send: () => null,
    cancel: () => {
      ended.resolve(true);
    },
    done,
  };
};

const TOOLS = [
  'mcp__hub__worktree_create',
  'mcp__hub__git_commit',
  'mcp__hub__git_log',
  'mcp__hub__git_show',
  'mcp__hub__git_read',
] as const satisfies ReadonlyArray<HubToolName>;

type Tool = (typeof TOOLS)[number];

let h: Harness;
const world = { user: 0, account: 0, agent: 0, project: 0, repo: '' };
let made = 0;

beforeAll(async () => {
  h = await startHarness({ runner });
});

afterAll(async () => {
  await h.stop();
});

// A fresh project with no GitHub repository, its default branch holding shared.txt.
beforeEach(async () => {
  if (world.user === 0) {
    world.user = await h.newUser();
    world.account = await h.newAccount(world.user);
  }
  made += 1;
  const project = await h.newHubProject(world.user, `Reading ${made}`);
  world.project = project.id;
  const { repoPath } = await import('../modules/worktrees/paths');
  world.repo = repoPath(project.id);
  await commitToBranch(world.repo, 'main', { 'shared.txt': 'one\ntwo\n' });
  world.agent = await h.newAgent(world.user, {
    name: 'Reader',
    tools: [...TOOLS],
    projectIds: [world.project],
  });
});

const plain = (text: string): string =>
  text.replace(/^Text between ⟦[0-9a-f]{8}⟧ and .*\n/, '').replaceAll(/⟦\/?[0-9a-f]{8}⟧/g, '');

interface Caller {
  sessionId: string;
  call: (
    tool: Tool,
    input?: Record<string, unknown>,
  ) => Promise<{ text: string; raw: string; error: boolean }>;
}

const caller = async (): Promise<Caller> => {
  const { default: Session } = await import('../database/models/Session');
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { hubToolLimits } = await import('../modules/claude/tools/settings');
  const { hubSettings } = await import('../modules/settings/hubSettings');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  const { user, account, agent, project } = world;
  await Session.create({
    id: sessionId,
    accountId: account,
    userId: user,
    agentId: agent,
    projectId: project,
  });
  await storeConversationMarker(sessionId);
  const limits = hubToolLimits(await hubSettings());
  const ops = opsMadeElsewhere(
    { userId: user, sessionId, agentId: agent },
    limits,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor([...TOOLS], ops as unknown as HubOps, limits);
  return {
    sessionId,
    call: async (tool, input = {}) => {
      const { runningTurn } = await import('../modules/sessions/turns');
      if (runningTurn(sessionId) === undefined) {
        const { dispatch } = await import('../modules/sessions/dispatch');
        await dispatch({
          userId: user,
          sessionId,
          text: 'run',
          skipRelevance: true,
          attach: () => () => undefined,
        });
      }
      const definition = set.tools[set.names.indexOf(tool)];
      if (definition === undefined) throw new Error(`no ${tool}`);
      const result = (await definition.handler(input, {})) as ToolText;
      const raw = result.content.map(({ text }) => text).join('\n');
      return { text: plain(raw), raw, error: result.isError === true };
    },
  };
};

// A session with a worktree on `branch` holding one commit with `message` that changes shared.txt.
const committed = async (
  branch: string,
  message: string,
  content = 'changed\n',
): Promise<{ session: Caller; path: string }> => {
  const session = await caller();
  const made = await session.call('mcp__hub__worktree_create', { branch });
  expect(made.error).toBe(false);
  const { default: Worktree } = await import('../database/models/Worktree');
  const row = await Worktree.findOne({ where: { sessionId: session.sessionId } });
  const path = row?.path ?? '';
  await writeFile(join(path, 'shared.txt'), content);
  expect((await session.call('mcp__hub__git_commit', { message })).error).toBe(false);
  return { session, path };
};

describe('git_log with bodies', () => {
  // Bug caught: the body field ignored, or a body leaking into the default answer. Tier: Medium.
  test('bodies true adds each message body, fenced; left out it is the subject lines as before', async () => {
    const { session } = await committed(
      'agent/bodies',
      'Fix thing\n\nBecause the old way lost rows.\nSecond line.',
    );
    const without = await session.call('mcp__hub__git_log', { limit: 2 });
    expect(without.text).toContain('Fix thing');
    expect(without.text).not.toContain('Because the old way');
    const withBodies = await session.call('mcp__hub__git_log', { limit: 2, bodies: true });
    expect(withBodies.error).toBe(false);
    expect(withBodies.text).toContain('Fix thing\nBecause the old way lost rows.\nSecond line.');
    // the body is outside text: inside the answer's fence
    expect(withBodies.raw).toMatch(
      /⟦([0-9a-f]{8})⟧Because the old way lost rows\.\nSecond line\.⟦\/\1⟧/,
    );
  });

  // Bug caught: a body holding the old record separator (0x1e) splitting one commit into two
  // entries. Tier: High (parser of untrusted text).
  test('a body holding control characters stays inside its own commit', async () => {
    const { session } = await committed('agent/ctrl', 'Odd\n\nbefore\x1eafter\x1fend');
    const log = await session.call('mcp__hub__git_log', { limit: 1, bodies: true });
    expect(log.text).toContain('before\x1eafter\x1fend');
    expect(log.text).toContain('The last 1 commits');
  });

  // Bug caught: bodies past the 1 MiB read cap read as a truncated or empty log, or as a raw
  // internal error, instead of a refusal naming the cause and the cure. Tier: Medium.
  test('bodies past what the hub reads at once are refused, naming the cure; without bodies it still answers', async () => {
    const { session, path } = await committed('agent/hugebody', 'Small');
    // a message past the cap, made with git directly: git_commit takes 10,000 characters at most
    const huge = Bun.spawn(
      [
        'git',
        '-c',
        'user.name=Writer',
        '-c',
        'user.email=writer@example.com',
        'commit',
        '--allow-empty',
        '-q',
        '-F',
        '-',
      ],
      { cwd: path, stdin: new Blob([`Huge\n\n${'x'.repeat(1_100_000)}\n`]), stderr: 'pipe' },
    );
    expect(await huge.exited).toBe(0);
    const refused = await session.call('mcp__hub__git_log', { limit: 5, bodies: true });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain('1 MiB');
    expect(refused.text).toContain('lower limit');
    const subjects = await session.call('mcp__hub__git_log', { limit: 5 });
    expect(subjects.error).toBe(false);
    expect(subjects.text).toContain('Huge');
  });
});

describe('git_show', () => {
  // Bug caught: the message cut to its subject, the author or date missing, or the diff not the
  // commit's own. Tier: Medium.
  test('shows a commit by branch name, full sha and short sha, with message, author and diff', async () => {
    const { session } = await committed(
      'agent/show',
      'Change shared\n\nWhy: the second line was wrong.',
      'one\nTWO\n',
    );
    const { repoGit } = await import('../modules/git/repoGit');
    const sha = (await repoGit.tipOf(world.repo, 'refs/heads/agent/show')) ?? '';
    const byBranch = await session.call('mcp__hub__git_show', { ref: 'agent/show' });
    expect(byBranch.error).toBe(false);
    expect(byBranch.text).toContain(`commit ${sha}`);
    expect(byBranch.text).toContain('Author: Reader');
    expect(byBranch.text).toMatch(/Date: {3}\d{4}-\d\d-\d\dT/);
    expect(byBranch.text).toContain('Change shared\n\nWhy: the second line was wrong.');
    expect(byBranch.text).toContain('shared.txt | 2 +-');
    expect(byBranch.text).toContain('-two\n+TWO');
    // outside text is inside the answer's fence
    expect(byBranch.raw).toMatch(/Author: ⟦([0-9a-f]{8})⟧.*⟦\/\1⟧/);
    expect((await session.call('mcp__hub__git_show', { ref: sha })).text).toContain('-two\n+TWO');
    expect((await session.call('mcp__hub__git_show', { ref: sha.slice(0, 9) })).text).toContain(
      `commit ${sha}`,
    );
  });

  // Bug caught: git_show needing a worktree, though it reads the project's repository. Tier: Medium.
  test('needs no worktree: a session with none shows the default branch', async () => {
    const session = await caller();
    const shown = await session.call('mcp__hub__git_show', { ref: 'main' });
    expect(shown.error).toBe(false);
    expect(shown.text).toContain('+two');
  });

  // Bug caught: paths ignored, or a commit with nothing under the paths shown as an empty answer.
  // Tier: Medium.
  test('paths limit the diff, and a commit with nothing under them says so', async () => {
    const { session } = await committed('agent/paths', 'Only shared', 'x\n');
    const same = await session.call('mcp__hub__git_show', {
      ref: 'agent/paths',
      paths: ['shared.txt'],
    });
    expect(same.text).toContain('shared.txt');
    const none = await session.call('mcp__hub__git_show', {
      ref: 'agent/paths',
      paths: ['other.txt'],
    });
    expect(none.text).toContain('No file changes in this commit under those paths');
    const escaped = await session.call('mcp__hub__git_show', {
      ref: 'agent/paths',
      paths: ['../etc/passwd'],
    });
    expect([escaped.error, escaped.text.includes('not one in your worktree')]).toEqual([
      true,
      true,
    ]);
  });

  // Bug caught: a ref starting with - reaching git as an option (--output=<file> writes a file;
  // -p, --help and others change what is read), or a ref syntax the hub cannot resolve safely.
  // Tier: High (untrusted input into a git argv).
  test.each([
    '-p',
    '--output=/tmp/pwned',
    '--help',
    '-',
    'HEAD',
    'main~1',
    'main^',
    'main:shared.txt',
    'a..b',
    'main@{1}',
    'refs/../x',
    '',
    'no spaces allowed',
  ])('refuses the ref %j before git sees it', async (ref) => {
    const session = await caller();
    const refused = await session.call('mcp__hub__git_show', { ref });
    expect(refused.error).toBe(true);
  });

  test('a name that is no commit here is refused naming it', async () => {
    const session = await caller();
    const refused = await session.call('mcp__hub__git_show', { ref: 'nowhere/at-all' });
    expect([
      refused.error,
      refused.text.includes('No branch, tag or commit named nowhere/at-all'),
    ]).toEqual([true, true]);
  });

  // Bug caught: a huge commit overrunning the answer's 60,000-character cap with the generic cut
  // instead of git_diff's, or reading all of it. Tier: Medium.
  test("a diff past the cap is cut with git_diff's message, inside 60,000 characters", async () => {
    const big = Array.from({ length: 6000 }, (_, i) => `line ${i} of a very long file`).join('\n');
    const { session } = await committed('agent/big', 'Big change', `${big}\n`);
    const shown = await session.call('mcp__hub__git_show', { ref: 'agent/big' });
    expect(shown.error).toBe(false);
    expect(shown.text).toMatch(
      /\[cut off: the diff was longer than \d+ bytes; name paths to see the rest\]/,
    );
    expect(shown.raw.length).toBeLessThanOrEqual(60_000);
  });
});

describe('git_read', () => {
  // Bug caught: a file read at the default branch's tip (recon's only place) instead of the branch
  // named, or one needing a worktree. Tier: Medium.
  test('reads a file at another branch, numbered, with no worktree', async () => {
    await committed('agent/read', 'Change shared', 'one\nbranch two\nthree\n');
    const reader = await caller();
    const onBranch = await reader.call('mcp__hub__git_read', {
      ref: 'agent/read',
      path: 'shared.txt',
    });
    expect(onBranch.error).toBe(false);
    expect(onBranch.text).toContain('shared.txt lines 1-3 of 3:');
    expect(onBranch.text).toContain('2  branch two');
    expect(onBranch.raw).toMatch(/⟦([0-9a-f]{8})⟧shared\.txt lines 1-3 of 3:[\s\S]*⟦\/\1⟧/);
    const onMain = await reader.call('mcp__hub__git_read', { ref: 'main', path: 'shared.txt' });
    expect(onMain.text).toContain('shared.txt lines 1-2 of 2:');
    expect(onMain.text).toContain('2  two');
    expect(onMain.text).not.toContain('branch two');
  });

  // Bug caught: fromLine ignored, or a folder not listed. Tier: Medium.
  test('fromLine pages a file and a folder lists its entries', async () => {
    const lines = Array.from({ length: 250 }, (_, i) => `row ${i + 1}`).join('\n');
    await commitToBranch(world.repo, 'main', {
      'dir/long.txt': `${lines}\n`,
      'dir/sub/inner.txt': 'x\n',
    });
    const reader = await caller();
    const first = await reader.call('mcp__hub__git_read', { ref: 'main', path: 'dir/long.txt' });
    expect(first.text).toContain('lines 1-200 of 250');
    expect(first.text).toContain('send fromLine 201 for the next part');
    const next = await reader.call('mcp__hub__git_read', {
      ref: 'main',
      path: 'dir/long.txt',
      fromLine: 201,
    });
    expect(next.text).toContain('lines 201-250 of 250');
    const listed = await reader.call('mcp__hub__git_read', { ref: 'main', path: 'dir' });
    expect(listed.text).toContain('dir/ is a folder with 2 entries:');
    expect(listed.text).toContain('  long.txt\n  sub/');
  });

  // Bug caught: a ref or path the hub should refuse reaching git or the file system. Tier: High.
  test.each<[string, Record<string, unknown>, string]>([
    [
      'a ref starting with -',
      { ref: '--output=/tmp/x', path: 'shared.txt' },
      'not a ref the hub takes',
    ],
    ['HEAD', { ref: 'HEAD', path: 'shared.txt' }, 'not a ref the hub takes'],
    [
      'an unknown branch',
      { ref: 'nowhere', path: 'shared.txt' },
      'No branch, tag or commit named nowhere',
    ],
    ['a path that climbs out', { ref: 'main', path: '../outside' }, 'refused'],
    ['an absolute path', { ref: 'main', path: '/etc/passwd' }, 'refused'],
    ['a path that is not there', { ref: 'main', path: 'missing.txt' }, 'Nothing is at that path'],
    ['fromLine past the end', { ref: 'main', path: 'shared.txt', fromLine: 99 }, 'past the end'],
  ])('refuses %s', async (_name, input, why) => {
    const reader = await caller();
    const refused = await reader.call('mcp__hub__git_read', input);
    expect([refused.error, refused.text.includes(why)]).toEqual([true, true]);
  });

  // Bug caught: a binary file's bytes printed. Tier: Medium.
  test('a binary file is reported, not shown', async () => {
    await commitToBranch(world.repo, 'main', { 'bin.dat': 'a\0b\0c' });
    const reader = await caller();
    const read = await reader.call('mcp__hub__git_read', { ref: 'main', path: 'bin.dat' });
    expect([read.error, read.text.includes('bin.dat is a binary file')]).toEqual([false, true]);
  });
});
