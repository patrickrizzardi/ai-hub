import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The agent list and the live/idle push read each agent's prompt total from a cache
 * (claude/context/promptTotalsCache.ts). Medium tier for the hit; the invalidation of each source
 * is the contract, and a stale total is a bug. Run with the compose stack up: see the harness header.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

interface World {
  userId: number;
  agentId: number;
  otherAgentId: number;
  ruleId: number;
  runbookId: number;
  roleId: number;
}

const buildWorld = async (): Promise<World> => {
  const { default: Agent } = await import('../database/models/Agent');
  const { default: Rule } = await import('../database/models/Rules');
  const { default: Runbook } = await import('../database/models/Runbook');
  const userId = await h.newUser();
  await h.newAccount(userId);
  const roleId = await h.newRole(userId, 'builders');
  const ruleId = await h.newRule(userId, {
    name: 'always rule',
    description: 'a rule the agent holds',
    content: 'Build it right.',
    trigger: { by: 'ALWAYS' },
  });
  const runbookId = await h.newRunbook(userId, {
    name: 'a runbook',
    description: 'a runbook the agent holds',
    content: 'Run it.',
  });
  const agentId = await h.newAgent(userId, {
    name: 'Cached',
    tools: ['Read'],
    ruleIds: [ruleId],
    runbookIds: [runbookId],
  });
  const otherAgentId = await h.newAgent(userId, { name: 'Other', tools: ['Read'] });
  await Rule.update({ headerTokens: 20, contentTokens: 100 }, { where: { id: ruleId } });
  await Runbook.update({ headerTokens: 30, contentTokens: 300 }, { where: { id: runbookId } });
  await Agent.update(
    { definitionTokens: 50, toolsTokens: 60 },
    { where: { id: [agentId, otherAgentId] } },
  );
  return { userId, agentId, otherAgentId, ruleId, runbookId, roleId };
};

interface Read {
  total: { tokens: number; complete: boolean };
  queries: number;
}

const readTotal = async (userId: number, agentId: number, fresh = false): Promise<Read> => {
  const { findAllAgents } = await import('../modules/library/agents');
  const { cachedPromptTotals } = await import('../modules/claude/context/promptTotalsCache');
  const { promptTotals } = await import('../modules/claude/context/contextBreakdown');
  const { sequelize } = await import('../database/models');
  const { measurementsSettled } = await import('../modules/claude/context/contextConstants');
  const agents = (await findAllAgents(userId)).filter(({ id }) => id === agentId);
  // a total that measures a text reads the user's account and secret, and the secret read writes the
  // table it read, so such a total is stale at once: the texts are measured before the read that is
  // counted, as a second read of a real agent finds them
  await promptTotals(userId, agents);
  await measurementsSettled();
  const spy = spyOn(sequelize, 'query');
  try {
    const answer = fresh
      ? await promptTotals(userId, agents)
      : await cachedPromptTotals(userId, agents);
    if (!answer.ok) throw new Error('the total failed');
    const total = answer.value.get(agentId);
    if (total === undefined) throw new Error('no total');
    return { total, queries: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
};

const totalOf = async (userId: number, agentId: number, fresh = false) =>
  (await readTotal(userId, agentId, fresh)).total;

const warm = async ({ userId, agentId }: World) => {
  const first = await readTotal(userId, agentId);
  expect(first.total.complete).toBe(true);
  const hit = await readTotal(userId, agentId);
  expect(hit.queries).toBe(0);
  expect(hit.total).toEqual(first.total);
  return first.total;
};

const expectRecomputed = async ({ userId, agentId }: World, before: { tokens: number }) => {
  const after = await readTotal(userId, agentId);
  expect(after.queries).toBeGreaterThan(0);
  expect(after.total).toEqual(await totalOf(userId, agentId, true));
  expect(after.total.tokens).not.toBe(before.tokens);
  const again = await readTotal(userId, agentId);
  expect(again.queries).toBe(0);
};

// Bug caught: every /agents call and live/idle push composed each agent's whole prompt again.
test('Medium: a second read of an unchanged agent costs no query and gives the same total', async () => {
  const world = await buildWorld();
  const first = await warm(world);
  expect(first).toEqual(await totalOf(world.userId, world.agentId, true));
});

// Bug caught: a stale total after a rule edit.
test('High: a rule change reaches the next read', async () => {
  const { default: Rule } = await import('../database/models/Rules');
  const world = await buildWorld();
  const before = await warm(world);
  await Rule.update({ contentTokens: 700 }, { where: { id: world.ruleId } });
  await expectRecomputed(world, before);
});

// Bug caught: a stale total after a runbook edit.
test('High: a runbook change reaches the next read', async () => {
  const { default: Runbook } = await import('../database/models/Runbook');
  const world = await buildWorld();
  const before = await warm(world);
  await Runbook.update({ headerTokens: 90 }, { where: { id: world.runbookId } });
  await expectRecomputed(world, before);
});

// Bug caught: a stale total after a role brought a rule in or out of an agent.
test('High: a role link that brings in a rule reaches the next read', async () => {
  const { default: AgentRole } = await import('../database/models/AgentRole');
  const { default: Rule } = await import('../database/models/Rules');
  const { default: RuleRole } = await import('../database/models/RuleRole');
  const world = await buildWorld();
  const roleRuleId = await h.newRule(world.userId, {
    name: 'role rule',
    description: 'a rule a role brings',
    content: 'Come with the role.',
    trigger: { by: 'ALWAYS' },
  });
  await Rule.update({ headerTokens: 20, contentTokens: 400 }, { where: { id: roleRuleId } });
  await RuleRole.create({ ruleId: roleRuleId, roleId: world.roleId, userId: world.userId });
  const before = await warm(world);
  await AgentRole.create({ agentId: world.agentId, roleId: world.roleId, userId: world.userId });
  await expectRecomputed(world, before);
});

// Bug caught: a stale total after an always-on note appeared.
test('High: a new always-on note reaches the next read', async () => {
  const { default: Note } = await import('../database/models/Note');
  const world = await buildWorld();
  const before = await warm(world);
  await Note.create({
    userId: world.userId,
    agentId: world.otherAgentId,
    projectId: null,
    title: 'a note for everyone',
    readWhen: 'Read when testing',
    body: 'body of the note',
    share: 'all' as never,
    trigger: 'ALWAYS' as never,
    expiresAt: null,
    archivedAt: null,
    headerTokens: 40,
    contentTokens: 200,
  });
  await expectRecomputed(world, before);
});

// Bug caught: a note that ran out stayed in the cached total, as no write marks an expiry.
test('High: an always-on note that expires leaves the total at its expiry', async () => {
  const { default: Note } = await import('../database/models/Note');
  const world = await buildWorld();
  await Note.create({
    userId: world.userId,
    agentId: world.agentId,
    projectId: null,
    title: 'a short-lived note',
    readWhen: 'Read when testing',
    body: 'body of the note',
    share: 'none' as never,
    trigger: 'ALWAYS' as never,
    expiresAt: new Date(Date.now() + 1500),
    archivedAt: null,
    headerTokens: 40,
    contentTokens: 200,
  });
  const before = await warm(world);
  await Bun.sleep(1700);
  await expectRecomputed(world, before);
});

// Bug caught: a stale total after an org line changed what the agent is told and granted.
test('High: an org line reaches the next read', async () => {
  const world = await buildWorld();
  const seatId = await h.newSeat(world.userId, world.agentId);
  const otherSeatId = await h.newSeat(world.userId, world.otherAgentId);
  const before = await warm(world);
  await h.newLine(world.userId, seatId, otherSeatId, 'delegate');
  await expectRecomputed(world, before);
});

// Bug caught: a stale total after an SSH grant gave the agent tools, and after the grant ran out.
test('High: an SSH grant reaches the next read, and its expiry does too', async () => {
  const { default: Server } = await import('../database/models/Server');
  const { default: ServerSettings } = await import('../database/models/ServerSettings');
  const { default: SshAccess } = await import('../database/models/SshAccess');
  const world = await buildWorld();
  await Server.create({
    userId: world.userId,
    name: 'box',
    host: 'box.example.com',
    port: 22,
    sshUser: 'ops',
  });
  await ServerSettings.create({ userId: world.userId, sshEnabled: true });
  const idle = await warm(world);
  await SshAccess.create({
    userId: world.userId,
    agentId: world.agentId,
    kind: 'base',
    level: 'admin',
    until: 'hours',
    hours: 1,
    expiresAt: new Date(Date.now() + 1500),
  });
  const granted = await readTotal(world.userId, world.agentId);
  expect(granted.queries).toBeGreaterThan(0);
  expect(granted.total.tokens).not.toBe(idle.tokens);
  expect(granted.total).toEqual(await totalOf(world.userId, world.agentId, true));
  await Bun.sleep(1700);
  await expectRecomputed(world, granted.total);
});

// Bug caught: a stale total after a setting the totals are built under changed.
test('High: a hub setting change reaches the next read', async () => {
  const { updateHubSettings } = await import('../modules/settings/hubSettings');
  const world = await buildWorld();
  await warm(world);
  await updateHubSettings({ waitTimeoutSeconds: 321 });
  const after = await readTotal(world.userId, world.agentId);
  expect(after.queries).toBeGreaterThan(0);
  expect(after.total).toEqual(await totalOf(world.userId, world.agentId, true));
});

// Bug caught: a stale total after the agent itself was saved with a different definition size.
test('High: a change to the agent row reaches the next read', async () => {
  const { default: Agent } = await import('../database/models/Agent');
  const world = await buildWorld();
  const before = await warm(world);
  await Agent.update({ definitionTokens: 900 }, { where: { id: world.agentId } });
  await expectRecomputed(world, before);
});

// Bug caught: a read that starts after a write inside an open transaction but before its commit
// cached the old rows, and the commit left them cached.
test('High: a write that commits after a read began is not hidden by that read', async () => {
  const { default: Rule } = await import('../database/models/Rules');
  const { sequelize } = await import('../database/models');
  const world = await buildWorld();
  const before = await warm(world);
  const transaction = await sequelize.transaction();
  await Rule.update({ contentTokens: 900 }, { where: { id: world.ruleId }, transaction });
  const duringTransaction = await totalOf(world.userId, world.agentId);
  expect(duringTransaction).toEqual(before);
  await transaction.commit();
  await expectRecomputed(world, before);
});

// Bug caught: edits made outside the hub's process stayed hidden for good.
test('Medium: an entry older than the max age is read again', async () => {
  const { cachedPromptTotals, PROMPT_TOTALS_MAX_AGE_MS } =
    await import('../modules/claude/context/promptTotalsCache');
  const { findAllAgents } = await import('../modules/library/agents');
  const world = await buildWorld();
  await warm(world);
  const agents = (await findAllAgents(world.userId)).filter(({ id }) => id === world.agentId);
  const queriesAt = async (now: number) => {
    const { sequelize } = await import('../database/models');
    const spy = spyOn(sequelize, 'query');
    try {
      await cachedPromptTotals(world.userId, agents, now);
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  };
  expect(await queriesAt(Date.now() + PROMPT_TOTALS_MAX_AGE_MS - 5000)).toBe(0);
  expect(await queriesAt(Date.now() + PROMPT_TOTALS_MAX_AGE_MS + 5000)).toBeGreaterThan(0);
});

// Bug caught: a total counted before its rule was measured (a lower bound) was kept as final.
test('High: a total that is not complete is not kept', async () => {
  const { default: Rule } = await import('../database/models/Rules');
  const world = await buildWorld();
  await Rule.update({ contentTokens: null }, { where: { id: world.ruleId } });
  const first = await totalOf(world.userId, world.agentId);
  expect(first.complete).toBe(false);
  const second = await readTotal(world.userId, world.agentId);
  expect(second.queries).toBeGreaterThan(0);
});

// Bug caught: raw SQL writes to tables with no model (most of the hub's tables) went unseen.
test('High: a raw write to a table that has no model is seen by the write hook', async () => {
  const { sequelize } = await import('../database/models');
  const { currentWriteSequence, loadTableCatalog, writtenSince } =
    await import('../database/tableWrites');
  await loadTableCatalog(sequelize);
  const before = currentWriteSequence();
  expect(writtenSince(before, ['sessionQuestions'], [])).toBe(false);
  await sequelize.query(`UPDATE "sessionQuestions" SET "id" = "id" WHERE false`);
  expect(writtenSince(before, ['sessionQuestions'], [])).toBe(true);
});

// Bug caught: deleting a row an unread table cascades from (a card an SSH grant lasts until) left
// the cached total with tools the grant no longer gives.
test('High: a delete that cascades into a table the total reads reaches the next read', async () => {
  const { default: Server } = await import('../database/models/Server');
  const { default: ServerSettings } = await import('../database/models/ServerSettings');
  const { default: SshAccess } = await import('../database/models/SshAccess');
  const { default: Task } = await import('../database/models/Task');
  const world = await buildWorld();
  await Server.create({
    userId: world.userId,
    name: 'box',
    host: 'box.example.com',
    port: 22,
    sshUser: 'ops',
  });
  await ServerSettings.create({ userId: world.userId, sshEnabled: true });
  const card = await Task.create({ userId: world.userId, title: 'card', status: 'inProgress' });
  await SshAccess.create({
    userId: world.userId,
    agentId: world.agentId,
    kind: 'base',
    level: 'admin',
    until: 'task',
    taskId: card.id,
  });
  const before = await warm(world);
  await card.destroy();
  await expectRecomputed(world, before);
});

// Bug caught: a card finishing ends its SSH grants in a database trigger, a write no query names,
// and the cached total kept the tools the grant no longer gives.
test('High: a card finishing that ends an SSH grant by trigger reaches the next read', async () => {
  const { default: Server } = await import('../database/models/Server');
  const { default: ServerSettings } = await import('../database/models/ServerSettings');
  const { default: SshAccess } = await import('../database/models/SshAccess');
  const { default: Task } = await import('../database/models/Task');
  const world = await buildWorld();
  await Server.create({
    userId: world.userId,
    name: 'box',
    host: 'box.example.com',
    port: 22,
    sshUser: 'ops',
  });
  await ServerSettings.create({ userId: world.userId, sshEnabled: true });
  const card = await Task.create({ userId: world.userId, title: 'card', status: 'inProgress' });
  await SshAccess.create({
    userId: world.userId,
    agentId: world.agentId,
    kind: 'base',
    level: 'admin',
    until: 'task',
    taskId: card.id,
  });
  const before = await warm(world);
  await Task.update({ status: 'done' }, { where: { id: card.id } });
  await expectRecomputed(world, before);
});
