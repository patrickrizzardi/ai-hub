import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import type { UsageRangeName } from '../../shared/validation/UsageStats';
import { newSession, sql, newWorld as worldOf } from './usageWorld';
import type { World } from './usageWorld';

/*
 * The rule effectiveness half of the Usage page's Rules and picker tab (shared/validation/
 * UsagePicker.ts RuleEffect), through the module at a fixed time.
 *
 * High tier: the owner keeps, rewrites or drops rules on these numbers, so a rule counted for an
 * agent that excluded it, a session an ALWAYS rule never reached, or a rule read as never picked
 * because of a pick outside the range would each read as a true finding and be acted on.
 */

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// A Wednesday; `week` is Monday the 9th 00:00 UTC to now.
const NOW = new Date('2026-11-11T16:00:00.000Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

const newWorld = async (): Promise<World> => worldOf(h);

const tab = async (userId: number, range: UsageRangeName = 'week') => {
  const { resolvePickerRange } = await import('../modules/usageStats/pickerRange');
  const { usagePicker } = await import('../modules/usageStats/picker');
  return usagePicker(
    userId,
    'relevance',
    await resolvePickerRange({ userId, purpose: 'relevance' }, range, 'UTC', NOW),
  );
};

// A rule of the user whose contentTokens the hub has measured.
const rule = async (
  userId: number,
  name: string,
  trigger: object,
  tokens: number | null,
  fields: { roleIds?: Array<number>; projectId?: number } = {},
): Promise<number> => {
  const id = await h.newRule(userId, {
    name,
    description: `${name} applies`,
    content: `${name}.`,
    trigger,
    ...fields,
  });
  await sql(`UPDATE "rules" SET "contentTokens" = $1 WHERE "id" = $2`, [tokens, id]);
  return id;
};

// The rule sent into the session at `at`, as sessions/ruleInjections.ts writes it.
const inject = async (world: World, sessionId: string, ruleId: number, at: Date): Promise<void> => {
  await sql(
    `INSERT INTO "sessionRuleInjections" ("sessionId", "ruleId", "userId", "createdAt")
     VALUES ($1, $2, $3, $4)`,
    [sessionId, ruleId, world.userId, at],
  );
};

// An answered picker call of the agent that picked these rules.
const pick = async (userId: number, agent: number, picked: Array<number>, at: Date) => {
  await sql(
    `INSERT INTO "modelCalls" ("purpose", "userId", "agentId", "model", "outcome", "timeoutMs",
       "latencyMs", "ruleCount", "pickedRuleIds", "createdAt")
     VALUES ('relevance', $1, $2, 'haiku', 'ok', 4000, 500, 4, $3::bigint[], $4)`,
    [userId, agent, picked, at],
  );
};

const ALWAYS = { by: 'ALWAYS' };
const RELEVANCE = { by: 'RELEVANCE' };

describe('rule effectiveness', () => {
  /*
   * Bug caught: an ALWAYS rule's reach read from injections (it has none, so it would read 0
   * sessions and 0 tokens added), a GLOB rule's from the agent's sessions (every session, not the
   * ones it fired in), or a session outside the range or of an agent that does not carry the rule
   * counted.
   */
  test("an ALWAYS rule's sessions reached against a GLOB rule's injections", async () => {
    const world = await newWorld();
    const alpha = await h.newAgent(world.userId, { name: 'alpha' });
    const beta = await h.newAgent(world.userId, { name: 'beta' });
    const always = await rule(world.userId, 'always on', ALWAYS, 100);
    const glob = await rule(world.userId, 'on ts files', { by: 'GLOB', globs: ['*.ts'] }, 50);
    // alpha carries the ALWAYS rule only; both carry the GLOB rule
    await sql(`INSERT INTO "agentRules" ("agentId", "ruleId", "userId") VALUES ($1, $2, $3)`, [
      alpha,
      always,
      world.userId,
    ]);
    for (const agent of [alpha, beta]) {
      await sql(`INSERT INTO "agentRules" ("agentId", "ruleId", "userId") VALUES ($1, $2, $3)`, [
        agent,
        glob,
        world.userId,
      ]);
    }
    const inRange = [
      await newSession(world, alpha, { createdAt: ago(HOUR) }),
      await newSession(world, alpha, { createdAt: ago(2 * HOUR) }),
      await newSession(world, alpha, { createdAt: ago(3 * HOUR) }),
    ];
    const beforeWeek = await newSession(world, alpha, { createdAt: ago(10 * DAY) });
    const betaSession = await newSession(world, beta, { createdAt: ago(HOUR) });
    await inject(world, inRange[0]!, glob, ago(HOUR));
    await inject(world, betaSession, glob, ago(HOUR));
    await inject(world, beforeWeek, glob, ago(10 * DAY));

    const { rules, alwaysByTokens } = await tab(world.userId);
    const [first, second] = rules;
    expect(first).toMatchObject({
      name: 'always on',
      trigger: 'ALWAYS',
      agents: 1,
      injected: null,
      picked: null,
      sessions: 3,
      tokensAdded: 300,
      injectedInto: [],
    });
    expect(second).toMatchObject({
      name: 'on ts files',
      trigger: 'GLOB',
      globs: ['*.ts'],
      agents: 2,
      injected: 2,
      sessions: 2,
      tokensAdded: 100,
    });
    expect(second?.injectedInto).toEqual([
      { agentId: alpha, name: 'alpha', sessions: 1 },
      { agentId: beta, name: 'beta', sessions: 1 },
    ]);
    expect(alwaysByTokens).toEqual([always]);
  });

  /*
   * Bug caught: "carried by" worked out apart from the Library, so a rule counted for an agent that
   * excluded it or missed the agent that has it only through a role.
   */
  test('a rule carried by an agent through a role, one that excluded it, and one that has it by hand', async () => {
    const world = await newWorld();
    const role = await h.newRole(world.userId, 'reviewers');
    const viaRole = await rule(world.userId, 'role rule', ALWAYS, 10, { roleIds: [role] });
    const carrier = await h.newAgent(world.userId, { name: 'carrier', roleIds: [role] });
    const excluder = await h.newAgent(world.userId, {
      name: 'excluder',
      roleIds: [role],
      excludedRuleIds: [viaRole],
    });
    const byHand = await h.newAgent(world.userId, { name: 'by hand', ruleIds: [viaRole] });
    for (const agent of [carrier, excluder, byHand]) {
      await newSession(world, agent, { createdAt: ago(HOUR) });
    }
    const [effect] = (await tab(world.userId)).rules;
    expect(effect?.carriedBy.map((a) => a.name)).toEqual(['by hand', 'carrier']);
    expect(effect).toMatchObject({ agents: 2, sessions: 2, tokensAdded: 20 });
  });

  /*
   * Bug caught: a project rule's reach counted by the agents carrying it, so it reads 0 sessions
   * while it is in the prompt of every session in its project.
   */
  test('an ALWAYS project rule reaches the sessions in its project', async () => {
    const world = await newWorld();
    const project = await h.newProject(world.userId, 'site');
    const agent = await h.newAgent(world.userId, { name: 'builder', projectIds: [project] });
    const projectRule = await rule(world.userId, 'site rule', ALWAYS, 7, { projectId: project });
    const inProject = await newSession(world, agent, { createdAt: ago(HOUR) });
    await sql(`UPDATE "sessions" SET "projectId" = $1 WHERE "id" = $2`, [project, inProject]);
    await newSession(world, agent, { createdAt: ago(HOUR) });
    const [effect] = (await tab(world.userId)).rules;
    expect(effect).toMatchObject({
      id: projectRule,
      projectId: project,
      sessions: 1,
      tokensAdded: 7,
    });
    expect(effect?.carriedBy.map((a) => a.name)).toEqual(['builder']);
  });

  /*
   * Picked, already sent and never picked. Bug caught: a pick outside the range making a rule look
   * picked, already sent going negative when a rule was injected more often than picked in the
   * range, or a rule picked by no call missing from the never-picked list.
   */
  test('picked, already sent, and never picked', async () => {
    const world = await newWorld();
    const agent = await h.newAgent(world.userId, { name: 'asker' });
    const r1 = await rule(world.userId, 'r1', RELEVANCE, 20);
    const r2 = await rule(world.userId, 'r2', RELEVANCE, 20);
    const r3 = await rule(world.userId, 'r3', RELEVANCE, 20);
    const r4 = await rule(world.userId, 'r4', RELEVANCE, 20);
    await sql(
      `INSERT INTO "agentRules" ("agentId", "ruleId", "userId")
       SELECT $1, x, $3 FROM unnest($2::bigint[]) x`,
      [agent, [r1, r2, r3, r4], world.userId],
    );
    for (const hours of [1, 2, 3]) await pick(world.userId, agent, [r1], ago(hours * HOUR));
    await pick(world.userId, agent, [r3], ago(HOUR));
    // r2 was picked before the week began
    await pick(world.userId, agent, [r2], ago(10 * DAY));
    const sessions = [
      await newSession(world, agent, { createdAt: ago(5 * HOUR) }),
      await newSession(world, agent, { createdAt: ago(4 * HOUR) }),
    ];
    for (const session of sessions) {
      await inject(world, session, r1, ago(HOUR));
      await inject(world, session, r3, ago(HOUR));
    }
    const answer = await tab(world.userId);
    const by = (name: string) => answer.rules.find((r) => r.name === name);
    expect([by('r1')?.picked, by('r1')?.injected, by('r1')?.alreadySent]).toEqual([3, 2, 1]);
    expect([by('r3')?.picked, by('r3')?.injected, by('r3')?.alreadySent]).toEqual([1, 2, 0]);
    expect([by('r2')?.picked, by('r4')?.picked]).toEqual([0, 0]);
    expect(answer.neverPicked.toSorted()).toEqual([r2, r4].toSorted());
    expect(answer.agents[0]).toMatchObject({ name: 'asker', rulesOffered: 4 });
    expect(answer.agents[0]?.relevanceRules.map((r) => [r.name, r.picked])).toEqual([
      ['r1', 3],
      ['r3', 1],
      ['r2', 0],
      ['r4', 0],
    ]);
    // all time sees the earlier pick
    expect((await tab(world.userId, 'all')).neverPicked).toEqual([r4]);
  });
});
