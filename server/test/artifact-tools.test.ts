import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import type { HubToolLimits } from '../modules/claude/tools/settings';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The artifact tools (claude/tools/artifacts.ts, sessions/hubArtifacts.ts) called through the
 * handler a run is served, bound to real sessions in a real database. Medium tier. Bug caught:
 * artifact_read answering "the hub could not do this" to a session dispatched by another session.
 */

const LIMITS: HubToolLimits = { toolTimeoutMs: 10_000, waitMs: 7_000 };

let h: Harness;
let user = 0;
let leadAgent = 0;
let workerAgent = 0;
let accountId = 0;

// A session of `agentId`, started by `parentSessionId` when given, its tools bound as a run's are.
const caller = async (agentId: number, parentSessionId: string | null) => {
  const { default: Session } = await import('../database/models/Session');
  const { hubToolsFor } = await import('../modules/claude/tools');
  const { opsMadeElsewhere } = await import('../modules/sessions/hubOpsElsewhere');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId,
    userId: user,
    agentId,
    projectId: null,
    noProject: true,
    parentSessionId,
  });
  const ops = opsMadeElsewhere(
    { userId: user, sessionId, agentId },
    LIMITS,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor(
    ['mcp__hub__artifact_create', 'mcp__hub__artifact_read'],
    ops as unknown as HubOps,
    LIMITS,
  );
  return {
    sessionId,
    call: async (tool: 'artifact_create' | 'artifact_read', input: Record<string, unknown>) => {
      const definition = set.tools[set.names.indexOf(`mcp__hub__${tool}`)];
      if (definition === undefined) throw new Error(`no ${tool}`);
      const result = (await definition.handler(input, {})) as ToolText;
      return {
        text: result.content.map(({ text }) => text).join('\n'),
        error: result.isError === true,
      };
    },
  };
};

beforeAll(async () => {
  h = await startHarness();
  user = await h.newUser();
  accountId = await h.newAccount(user);
  const tools = ['mcp__hub__artifact_create', 'mcp__hub__artifact_read'];
  leadAgent = await h.newAgent(user, { name: 'Lead', tools });
  workerAgent = await h.newAgent(user, { name: 'Worker', tools });
  const [leadSeat, workerSeat] = await Promise.all([
    h.newSeat(user, leadAgent),
    h.newSeat(user, workerAgent),
  ]);
  await h.newLine(user, leadSeat, workerSeat, 'delegate');
});

afterAll(async () => {
  await h.stop();
});

const makeArtifactAsLead = async () => {
  const lead = await caller(leadAgent, null);
  const made = await lead.call('artifact_create', {
    title: 'Rubric',
    frames: [{ label: 'Rubric', kind: 'markdown', content: '# Rubric text' }],
  });
  expect(made.error).toBe(false);
  const id = /Created artifact ([0-9a-f-]{36})/.exec(made.text)?.[1] ?? '';
  return { lead, id, worker: await caller(workerAgent, lead.sessionId) };
};

describe('artifact_read', () => {
  test('a session dispatched by the maker reads the maker’s artifact, however it names it', async () => {
    const { id, worker } = await makeArtifactAsLead();
    const references = [
      id,
      id.toUpperCase(),
      `  ${id}\n`,
      `/artifacts/${id}`,
      `/artifacts/${id}/`,
      `https://hub.example.com/artifacts/${id}?tab=2#top`,
      `/artifacts/boards/${id}`,
    ];
    for (const artifact of references) {
      const read = await worker.call('artifact_read', { artifact, version: 1 });
      expect(read.text).toContain('# Rubric text');
      expect(read.error).toBe(false);
    }
    const past = await worker.call('artifact_read', { artifact: id, version: 2 });
    expect(past.error).toBe(true);
    expect(past.text).toContain('This artifact has versions 1 to 1');
  });

  // Bug caught: a database error read as "the hub could not do this. Try again later", which
  // names nothing the agent or the owner can act on (card #733).
  test('a database failure is shown with its redacted reason, not the generic text', async () => {
    const { id, worker } = await makeArtifactAsLead();
    const { sequelize } = await import('../database/models');
    await sequelize.query('ALTER TABLE "artifactMarks" RENAME TO "artifactMarksAway"');
    try {
      const read = await worker.call('artifact_read', { artifact: id });
      expect(read.error).toBe(true);
      expect(read.text).not.toContain('could not do this');
      expect(read.text).toContain('SQLSTATE 42P01');
      expect(read.text).not.toContain('artifactMarks');
    } finally {
      await sequelize.query('ALTER TABLE "artifactMarksAway" RENAME TO "artifactMarks"');
    }
  });
});
