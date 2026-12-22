import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Turn, TurnResult } from '../modules/claude/execute';
import type { StartTurn } from '../modules/sessions/turns';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

let db: ScratchDatabase;
let turns: typeof import('../modules/sessions/turns');
let runState: typeof import('../modules/sessions/runState');
let pauseAllModule: typeof import('../modules/sessions/pauseAll');
let sessionsModule: typeof import('../modules/sessions/sessions');
let placesModule: typeof import('../modules/sessions/places');
let Session: typeof import('../database/models/Session').default;
let Project: typeof import('../database/models/Project').default;
let userId: number;
let accountId: number;

beforeAll(async () => {
  db = await startScratchDatabase();
  const { default: User } = await import('../database/models/User');
  const { default: Account } = await import('../database/models/Account');
  userId = (await User.create({ email: 'count@test.local', password: 'unused', name: 'C' })).id;
  accountId = (await Account.create({ userId, name: 'Claude', weeklyReset: new Date() })).id;
  ({ default: Session } = await import('../database/models/Session'));
  ({ default: Project } = await import('../database/models/Project'));
  turns = await import('../modules/sessions/turns');
  runState = await import('../modules/sessions/runState');
  pauseAllModule = await import('../modules/sessions/pauseAll');
  sessionsModule = await import('../modules/sessions/sessions');
  placesModule = await import('../modules/sessions/places');
});

afterAll(async () => {
  await db.stop();
});

const holdingTurn = (): Turn => {
  const { promise, resolve } = Promise.withResolvers<TurnResult>();
  return {
    send: () => null,
    cancel: () => {
      resolve({
        blocks: [],
        resultUuid: crypto.randomUUID(),
        isError: false,
        cancelled: true,
        terminalReason: null,
        turnUsd: 0,
        totalUsd: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        durationMs: 0,
        contextUsed: null,
        contextMax: 200_000,
        undelivered: [],
        systemPrompt: [],
        contextNudgeTokens: 0,
        contextNudged: false,
        stalled: false,
        failure: null,
      });
    },
    done: promise,
  };
};

const startsHoldingTurn: StartTurn = () => holdingTurn();

interface SessionSpec {
  readonly projectId?: number;
  readonly parentSessionId?: string;
  readonly runs: boolean;
  readonly paused?: boolean;
}

const sessionOf = async ({
  projectId,
  parentSessionId,
  runs,
  paused,
}: SessionSpec): Promise<string> => {
  const id = crypto.randomUUID();
  await Session.create({
    id,
    accountId,
    userId,
    projectId: projectId ?? null,
    parentSessionId: parentSessionId ?? null,
    paused: paused ?? false,
  });
  if (runs) turns.deliver({ sessionId: id, userId, agentId: 1 }, 'go', startsHoldingTurn, true);
  return id;
};

// Bug: the projects list counted the sessions the server calls active, among them a session with no
// run of its own that only had an agent running below it, so AI Hub read "13 running" while the
// global bar read "12 running". High tier: the bar's running count gates Stop all and Kill all.
test("High: the bar, each project, the width limit and a session's agents running count the same sessions, an idle lead in none", async () => {
  const [hub, deals] = await Promise.all(
    ['AI Hub', 'Talo Deals'].map((name) =>
      Project.create({ userId, name, workspacePath: `/${name}` }),
    ),
  );
  if (hub === undefined || deals === undefined) throw new Error('projects not created');

  const hubLead = await sessionOf({ projectId: hub.id, runs: false });
  await sessionOf({ projectId: hub.id, parentSessionId: hubLead, runs: true });
  const hubWaiting = await sessionOf({ projectId: hub.id, parentSessionId: hubLead, runs: true });
  runState.markWaiting(hubWaiting, 'agents');
  await sessionOf({ projectId: hub.id, parentSessionId: hubLead, runs: true, paused: true });
  const hubScratchParent = await sessionOf({
    projectId: hub.id,
    parentSessionId: hubLead,
    runs: false,
  });
  await sessionOf({ parentSessionId: hubScratchParent, runs: true });
  await sessionOf({ projectId: hub.id, parentSessionId: hubLead, runs: false });
  await sessionOf({ projectId: deals.id, runs: true });
  await sessionOf({ projectId: deals.id, runs: false });
  await sessionOf({ runs: true });

  const state = await pauseAllModule.findPauseAll(userId);

  expect(state.running).toBe(6);
  const byProject = new Map(
    state.runningByProject.map((entry) => [entry.projectId, entry.running]),
  );
  expect(byProject.get(hub.id)).toBe(4);
  expect(byProject.get(deals.id)).toBe(1);
  expect(state.runningIds).toHaveLength(state.running);

  const views = await sessionsModule.findTree(userId, hubLead);
  const leadView = views.find((view) => view.id === hubLead);
  expect(leadView).toMatchObject({ active: true, state: 'idle', agentsRunning: 4 });

  const seat = { agentId: 1, name: 'seat', maxRunning: null };
  const refusedAtTheBarsCount = placesModule.reservePlaces(userId, seat, state.running);
  await expect(refusedAtTheBarsCount).rejects.toThrow(`${state.running} of your agents`);
  const releaseUnderCap = await placesModule.reservePlaces(userId, seat, state.running + 1);
  releaseUnderCap();

  const projectTotal = state.runningByProject.reduce((total, entry) => total + entry.running, 0);
  expect(projectTotal).toBeLessThanOrEqual(state.running);
});

// Bug class: the bar's "leads" counted apart from its total, so leads plus agents could miss the
// total. A lead is a running session with an agent of its own below it; it is one of runningIds.
test('High: runningLeadIds are running sessions that dispatched an agent, and leads plus agents is the total', async () => {
  const runningLead = await sessionOf({ runs: true });
  await sessionOf({ parentSessionId: runningLead, runs: true });
  await sessionOf({ parentSessionId: runningLead, runs: false });
  const leadOfRetiredOnly = await sessionOf({ runs: true });
  const retiredChild = await sessionOf({ parentSessionId: leadOfRetiredOnly, runs: false });
  await Session.update({ retired: true }, { where: { id: retiredChild } });
  const idleLead = await sessionOf({ runs: false });
  await sessionOf({ parentSessionId: idleLead, runs: true });

  const state = await pauseAllModule.findPauseAll(userId);

  expect(state.runningLeadIds).toContain(runningLead);
  expect(state.runningLeadIds).not.toContain(leadOfRetiredOnly);
  expect(state.runningLeadIds).not.toContain(idleLead);
  expect(state.runningLeadIds.every((id) => state.runningIds.includes(id))).toBe(true);
  expect(new Set(state.runningLeadIds).size).toBe(state.runningLeadIds.length);
});
