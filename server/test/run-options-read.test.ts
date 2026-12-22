import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { HubToolSet } from '../modules/claude/tools';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Medium: the tool list a turn runs with (sessions/runOptions.ts). Bug caught: an agent whose
 * definition grants only hub tools (the Runbook Author on card #2026) runs without the CLI's Read,
 * so a tool result over the inline limit, which the CLI saves to a file, can never be opened.
 */

let db: ScratchDatabase;
let userId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  userId = (await User.create({ email: 'r@test.local', password: 'unused', name: 'R' })).id;
});

afterAll(async () => {
  await db.stop();
});

const HUB_NOTE_TOOL = 'mcp__hub__read_note';
const hubToolSet: HubToolSet = { names: [HUB_NOTE_TOOL], tools: [], timeoutMs: 1000 };

const toolsOfTurn = async ({
  agentTools,
  hubTools,
  withRemoteServer,
  mode,
}: {
  agentTools: Array<string>;
  hubTools: HubToolSet | null;
  withRemoteServer: boolean;
  mode: 'work' | 'consult';
}): Promise<Array<string>> => {
  const { createMcpServer } = await import('../modules/mcp/servers');
  const { saveAgent, findAgent } = await import('../modules/library/agents');
  const { buildRunOptions } = await import('../modules/sessions/runOptions');
  const mcpServerIds = withRemoteServer
    ? [
        (
          await createMcpServer(userId, {
            name: `remote_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
            url: 'https://mcp.example.test/mcp',
            apiKey: 'unused-key',
          })
        ).id,
      ]
    : [];
  const { id } = await saveAgent(userId, {
    name: `Reader ${crypto.randomUUID()}`,
    definition: 'You read.',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: agentTools,
    mcpServerIds,
  });
  const options = await buildRunOptions(await findAgent(userId, id), '/workspaces/unused', 't', {
    sessionId: crypto.randomUUID(),
    hubTools,
    lineContext: [],
    mode,
    rows: { runbooks: [], rules: [], notes: [] },
  });
  return options.tools;
};

test('Medium: every run that holds a tool holds Read once, and a run that holds none gets nothing', async () => {
  const hubToolsOnly = await toolsOfTurn({
    agentTools: [],
    hubTools: hubToolSet,
    withRemoteServer: false,
    mode: 'work',
  });
  expect(hubToolsOnly).toEqual([HUB_NOTE_TOOL, 'Read']);

  const listsReadItself = await toolsOfTurn({
    agentTools: ['Read', 'Grep'],
    hubTools: hubToolSet,
    withRemoteServer: false,
    mode: 'work',
  });
  expect(listsReadItself.filter((name) => name === 'Read')).toHaveLength(1);
  expect(listsReadItself).toContain('Grep');

  const remoteServerOnly = await toolsOfTurn({
    agentTools: [],
    hubTools: null,
    withRemoteServer: true,
    mode: 'work',
  });
  expect(remoteServerOnly).toEqual(['Read']);

  const holdsNothing = await toolsOfTurn({
    agentTools: [],
    hubTools: hubToolSet,
    withRemoteServer: true,
    mode: 'consult',
  });
  expect(holdsNothing).toEqual([]);

  const notGrantedMore = await toolsOfTurn({
    agentTools: ['Grep'],
    hubTools: null,
    withRemoteServer: false,
    mode: 'work',
  });
  expect(notGrantedMore).toEqual(['Grep', 'Read']);
});
