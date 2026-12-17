import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * GET /api/v1/agents reads every agent's grants, line context and always-on notes in batches
 * (org/reach.ts, claude/context/lineContext.ts, notes/audience.ts), so the page costs the same
 * queries for 2 agents as for 20, and each agent's total is what its own path (a batch of one,
 * what the single-agent push reads) gives. Medium tier: the page read about 1,500 queries for 69
 * agents, one set per agent. A world has roles, seats, lines of every kind, notes of every share,
 * and ssh access, so every batched path runs. Run with the compose stack up: see the harness header.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ measureTokens: async (texts) => texts.map((text) => text.length) });
});

afterAll(async () => {
  await h.stop();
});

interface World {
  userId: number;
  agentIds: Array<number>;
}

const HUB_TOOLS = [
  'mcp__hub__list_notes',
  'mcp__hub__read_note',
  'mcp__hub__list_projects',
  'mcp__hub__view_org',
];

const buildWorld = async (agentCount: number): Promise<World> => {
  const { default: Note } = await import('../database/models/Note');
  const { default: NoteRole } = await import('../database/models/NoteRole');
  const { default: Server } = await import('../database/models/Server');
  const { default: ServerSettings } = await import('../database/models/ServerSettings');
  const { default: SshAccess } = await import('../database/models/SshAccess');
  const userId = await h.newUser();
  const roleIds = await Promise.all(
    ['builders', 'reviewers', 'writers'].map((name) => h.newRole(userId, name)),
  );
  const ruleId = await h.newRule(userId, {
    name: 'shared rule',
    description: 'a rule every builder holds',
    content: 'Build it right.',
    trigger: { by: 'ALWAYS' },
    roleIds: [roleIds[0] as number],
  });
  const runbookId = await h.newRunbook(userId, {
    name: 'shared runbook',
    description: 'a runbook every reviewer holds',
    content: 'Review it.',
    roleIds: [roleIds[1] as number],
  });
  const agentIds: Array<number> = [];
  for (let i = 0; i < agentCount; i += 1) {
    agentIds.push(
      await h.newAgent(userId, {
        name: `Agent ${String(i).padStart(2, '0')}`,
        description: `agent number ${i}`,
        tools: ['Read', ...HUB_TOOLS.slice(0, 1 + (i % HUB_TOOLS.length))],
        roleIds: [roleIds[i % roleIds.length] as number],
        ruleIds: i % 2 === 0 ? [ruleId] : [],
        runbookIds: i % 3 === 0 ? [runbookId] : [],
      }),
    );
  }
  const seatIds: Array<number> = [];
  for (const [i, agentId] of agentIds.entries()) {
    seatIds.push(await h.newSeat(userId, agentId, i % 4 === 0 ? 2 : null));
  }
  const leaderSeat = seatIds[0] as number;
  for (const [i, seatId] of seatIds.entries()) {
    if (i === 0) continue;
    await h.newLine(userId, leaderSeat, seatId, 'delegate');
    if (i % 3 === 0) await h.newLine(userId, seatId, leaderSeat, 'consult');
    if (i % 5 === 0) await h.newLine(userId, seatId, seatIds[1] as number, 'observe');
  }
  const notes = await Note.bulkCreate(
    agentIds.flatMap((agentId, i) =>
      (['none', 'all', 'role'] as const).map((share) => ({
        userId,
        agentId,
        projectId: null,
        title: `note ${i} ${share}`,
        readWhen: 'Read when testing',
        body: `body of note ${i} shared with ${share}`,
        share: share as never,
        trigger: 'ALWAYS' as never,
        expiresAt: null,
        archivedAt: null,
      })),
    ),
  );
  await NoteRole.bulkCreate(
    notes
      .filter((note) => note.share === 'role')
      .map((note) => ({ noteId: note.id, roleId: roleIds[0] as number, userId })),
  );
  await Server.create({ userId, name: 'box', host: 'box.example.com', port: 22, sshUser: 'ops' });
  await ServerSettings.create({ userId, sshEnabled: true });
  await SshAccess.bulkCreate(
    agentIds.slice(0, 4).map((agentId, i) => ({
      userId,
      agentId,
      kind: 'base' as const,
      level: i % 2 === 0 ? ('admin' as const) : ('observe' as const),
      until: 'none' as const,
    })),
  );
  return { userId, agentIds };
};

const listAgents = async (
  userId: number,
): Promise<Array<{ id: number; promptTokens: number; promptComplete: boolean }>> => {
  const response = await h.api(userId, 'GET', '/api/v1/agents');
  expect(response.status).toBe(200);
  return response.json as Array<{ id: number; promptTokens: number; promptComplete: boolean }>;
};

const queriesOfListing = async (userId: number): Promise<number> => {
  const { sequelize } = await import('../database/models');
  const { clearPromptTotalsCache } = await import('../modules/claude/context/promptTotalsCache');
  await listAgents(userId);
  clearPromptTotalsCache();
  const spy = spyOn(sequelize, 'query');
  try {
    await listAgents(userId);
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
};

// Bug caught: the agent list read each agent's grants, line context and notes with queries of its
// own, so its cost grew with the number of agents (1,535 queries for 69).
test('the agent list costs the same queries for 2 agents as for 20', async () => {
  const small = await buildWorld(2);
  const large = await buildWorld(20);
  const smallQueries = await queriesOfListing(small.userId);
  const largeQueries = await queriesOfListing(large.userId);
  expect(largeQueries).toBe(smallQueries);
  expect(largeQueries).toBeLessThan(80);
});

// Bug caught: a batched read that lets one agent's seat, notes or access leak into another's. Each
// agent's grants, line context, notes and total in the page equal what its own path reads.
test('each agent in the list gets the grants, line context, notes and total its own path reads', async () => {
  const { grantedHubTools, grantedHubToolsFor } = await import('../modules/org/reach');
  const { buildLineContext, buildLineContexts } =
    await import('../modules/claude/context/lineContext');
  const { loadAudienceNotes, loadAudienceNotesFor } =
    await import('../modules/claude/context/loadContext');
  const { promptTotals } = await import('../modules/claude/context/contextBreakdown');
  const { findAllAgents } = await import('../modules/library/agents');
  const { userId, agentIds } = await buildWorld(12);
  const agents = await findAllAgents(userId);

  const batchedGranted = await grantedHubToolsFor(userId, agentIds, null);
  const batchedLines = await buildLineContexts(userId, agents);
  const batchedNotes = await loadAudienceNotesFor(userId, agentIds, null);
  const batchedTotals = await promptTotals(userId, agents);
  if (!batchedNotes.ok || !batchedTotals.ok) throw new Error('the batched reads failed');
  const listed = new Map((await listAgents(userId)).map((row) => [row.id, row]));

  expect([...batchedGranted.values()].some((granted) => granted.length > 0)).toBe(true);
  expect([...batchedLines.values()].some((blocks) => blocks.length > 0)).toBe(true);
  expect([...batchedNotes.value.values()].some((notes) => notes.length > 0)).toBe(true);
  for (const agent of agents) {
    expect(batchedGranted.get(agent.id)).toEqual(await grantedHubTools(userId, agent.id, null));
    expect(batchedLines.get(agent.id)).toEqual(await buildLineContext(agent));
    const ownNotes = await loadAudienceNotes(agent, null);
    if (!ownNotes.ok) throw new Error('the notes read failed');
    expect(batchedNotes.value.get(agent.id)?.map(({ id }) => id)).toEqual(
      ownNotes.value.map(({ id }) => id),
    );
    const ownTotal = await promptTotals(userId, [agent]);
    if (!ownTotal.ok) throw new Error('the total failed');
    expect(batchedTotals.value.get(agent.id)).toEqual(ownTotal.value.get(agent.id));
    expect(listed.get(agent.id)?.promptTokens).toBe(batchedTotals.value.get(agent.id)?.tokens);
  }
});
