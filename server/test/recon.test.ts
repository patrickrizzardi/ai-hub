import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { HubToolDefinition } from '../modules/claude/tools';
import type { ToolText } from '../modules/claude/tools/contract';
import { repoPath } from '../modules/worktrees/paths';
import { projectTip } from '../modules/board/execution';
import { commitToBranch, startHarness } from './harness';
import type { Harness } from './harness';
import { textOf as messageText } from '../modules/claude/turnInput';

/*
 * The recon hub tool as an agent calls it: the real app, database and hub tool path with the agent
 * runner replaced by a stub (harness.ts, as in board-tools.test.ts), the tool called through the
 * handler its run was given, reading a real hub repository with real git. Medium tier: one flow
 * per contract the caller depends on. Run with the compose stack up: see harness.ts.
 */

const runs: Array<{ sessionId: string; prompt: string; options: RunOptions }> = [];

const stubRunner: typeof startTurn = (prompt, session, options, { emit }) => {
  runs.push({
    sessionId: session.id,
    prompt: typeof prompt === 'string' ? prompt : messageText(prompt.at(-1) ?? ''),
    options,
  });
  const tokens = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
  const done = (async () => {
    await Bun.sleep(5);
    emit({
      type: 'turnEnd',
      resultUuid: crypto.randomUUID(),
      isError: false,
      cancelled: false,
      terminalReason: null,
      undelivered: [],
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      sessionId: session.id,
    });
    return {
      blocks: [{ kind: 'answer' as const, text: 'ok' }],
      resultUuid: crypto.randomUUID(),
      isError: false,
      failure: null,
      cancelled: false,
      terminalReason: null,
      turnUsd: 0,
      totalUsd: 0,
      tokens,
      durationMs: 0,
      stalled: false,
      contextUsed: 10,
      contextMax: 200_000,
      undelivered: [],
      systemPrompt: [],
      contextNudgeTokens: 0,
      contextNudged: false,
    };
  })();
  return { send: () => null, cancel: () => undefined, done };
};

let h: Harness;

type Call = (tool: string, input: Record<string, unknown>) => Promise<ToolText>;

const textOf = (result: ToolText): string => result.content.map((part) => part.text).join('\n');

const toolsOf =
  (options: RunOptions): Call =>
  async (tool, input) => {
    const definition = (options.hubTools?.tools ?? []).find(
      (candidate: HubToolDefinition) => candidate.name === tool,
    );
    if (definition === undefined) throw new Error(`the run has no ${tool}`);
    return (await definition.handler(input, { signal: new AbortController().signal })) as ToolText;
  };

const untilRun = async (
  find: (run: (typeof runs)[number]) => boolean,
): Promise<(typeof runs)[number]> => {
  for (let waited = 0; waited < 5000; waited += 5) {
    const found = runs.find(find);
    if (found !== undefined) return found;
    await Bun.sleep(5);
  }
  throw new Error('the run did not start');
};

const lineCount = (n: number): string =>
  Array.from({ length: n }, (_, index) => `line ${index + 1}`).join('\n') + '\n';

let w: { user: number; project: number; legacy: number; sha: string; recon: Call };

beforeAll(async () => {
  h = await startHarness({
    runner: stubRunner,
    measureTokens: async (texts) => Promise.resolve(texts.map((text) => text.length)),
    measureToolTokens: async (tools) => Promise.resolve(tools.length),
    measureHubToolTokens: async () => Promise.resolve(1),
  });
  const user = await h.newUser();
  await h.newAccount(user);
  const { id: project } = await h.newHubProject(user, 'alpha');
  // a project the hub has no repository of (a folder only, not on the hub layout)
  const legacy = await h.newProject(user, 'legacy');
  const files: Record<string, string> = { 'src/long.ts': lineCount(250), 'docs/spec.md': 'spec\n' };
  for (let n = 1; n <= 60; n += 1) files[`src/many/f${n}.ts`] = 'const needle = 1;\n';
  await commitToBranch(repoPath(project), 'main', files);
  const sha = await projectTip(user, project);
  if (sha === null) throw new Error('the project has no tip');
  const agent = await h.newAgent(user, {
    name: 'Planner',
    tools: ['Read', 'mcp__hub__recon'],
    projectIds: [project, legacy],
  });
  const socket = h.connect(user);
  await socket.opened;
  socket.send({ type: 'send', agentId: agent, projectId: project, text: 'planner run' });
  const run = await untilRun((candidate) => candidate.prompt === 'planner run');
  await socket.close();
  w = { user, project, legacy, sha, recon: toolsOf(run.options) };
});

afterAll(async () => {
  await h.stop();
});

const ask = async (requests: Array<Record<string, unknown>>, projectId?: number): Promise<string> =>
  textOf(await w.recon('recon', { requests, ...(projectId === undefined ? {} : { projectId }) }));

describe('recon', () => {
  // Bug caught: a citation off by one line, a missing or wrong commit sha (so a worker trusts lines
  // that moved), or a cut excerpt that does not say it was cut and how to read on.
  test('a file is read as numbered lines at the project commit, capped, and cited', async () => {
    const first = await ask([{ path: 'src/long.ts' }]);
    expect(first).toContain(`read at commit ${w.sha}`);
    expect(first).toContain('src/long.ts lines 1-200 of 250:');
    expect(first).toContain('  1  line 1\n');
    expect(first).toContain('200  line 200');
    expect(first).not.toContain('line 201');
    expect(first).toContain('send fromLine 201 for the next part');
    expect(first.endsWith(`citations (commit ${w.sha.slice(0, 12)}):\nsrc/long.ts:1-200`)).toBe(
      true,
    );
    const rest = await ask([{ path: 'src/long.ts', fromLine: 201 }, { path: 'docs' }]);
    expect(rest).toContain('201  line 201');
    expect(rest).toContain('docs/ is a folder with 1 entries:\n  spec.md');
    expect(
      rest.endsWith('citations (commit ' + w.sha.slice(0, 12) + '):\nsrc/long.ts:201-250\ndocs'),
    ).toBe(true);
  });

  // Bug caught: a path that climbs out of the repository (or an absolute one) reading something it
  // must not, or a refusal that gives no reason and still lists a citation.
  test('a path outside the repository is refused with the reason and cited as nothing', async () => {
    const text = await ask([
      { path: '../../etc/passwd' },
      { path: '/etc/passwd' },
      { path: 'src/../x' },
    ]);
    expect(text.match(/refused\./g)?.length).toBe(3);
    expect(text).toContain('relative to the repository root');
    expect(text).toContain('A path may not hold a backslash or a . or .. segment');
    expect(text.endsWith('citations: none')).toBe(true);
    expect(text).not.toContain('root:');
  });

  // Bug caught: a grep flooding the answer with every hit, hits without a path and line, a hit
  // cited at the wrong place, or `in` searching the whole repository anyway.
  test('grep hits are capped at 50, cited per line, and narrowed by in', async () => {
    const all = await ask([{ grep: 'needle' }]);
    expect(all).toContain('grep "needle": 50 matches, the first 50 of more');
    expect(
      all.split('\n').filter((line) => /^citations/.test(line) || /\.ts:1-1$/.test(line)).length,
    ).toBe(51);
    expect(all).toMatch(/\n {2}src\/many\/f\d+\.ts:1 {2}const needle = 1;/);
    const narrow = await ask([{ grep: 'line 7$', in: 'src/long.ts' }, { grep: '(' }]);
    expect(narrow).toContain('grep "line 7$" in src/long.ts: 1 match:');
    expect(narrow).toContain('src/long.ts:7-7');
    expect(narrow).toContain('refused. git cannot use "(" as an extended regular expression');
  });

  // Bug caught: a project the hub holds no repository of throwing or answering with a sha and
  // citations that name nothing, instead of the one line saying nothing was read.
  test('a project with no repository the hub reads answers one line, no sha, no citations', async () => {
    const text = await ask([{ path: 'src/a.ts' }], w.legacy);
    expect(text).toBe(
      'Recon read nothing: The hub has no repository of project legacy that it can read (the project is not on the hub layout yet), so there is no commit to cite.\ncitations: none',
    );
  });
});
