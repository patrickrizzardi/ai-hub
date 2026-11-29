import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HubToolName } from '../../shared/validation/Claude';
import type { startTurn } from '../modules/claude/execute';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import { commitToBranch } from './harness';
import { startHarness } from './harness';
import type { Harness } from './harness';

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
});
