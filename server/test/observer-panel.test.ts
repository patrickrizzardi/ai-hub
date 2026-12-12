import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { sequelize } from '../database/models';
import Run from '../database/models/Run';
import Session from '../database/models/Session';
import { recordSuggestion, saveObserverSession } from '../modules/observers/store';
import { suggestOps } from '../modules/sessions/hubSuggest';
import { SessionTreeEntrySchema } from '../../shared/validation/Session';
import type { SessionTreeEntry } from '../../shared/validation/Session';
import { startHarness } from './harness';
import type { Harness } from './harness';

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

interface World {
  user: number;
  accountId: number;
  lead: number;
  sub: number;
  watcher: number;
  auditor: number;
}

const worldOf = async (): Promise<World> => {
  const user = await h.newUser();
  const accountId = await h.newAccount(user);
  const [lead, sub, watcher, auditor] = await Promise.all([
    h.newAgent(user, { name: 'Lead' }),
    h.newAgent(user, { name: 'Sub' }),
    h.newAgent(user, { name: 'Watcher' }),
    h.newAgent(user, { name: 'Auditor' }),
  ]);
  const [leadSeat = 0, subSeat = 0, watcherSeat = 0, auditorSeat = 0] = await Promise.all(
    [lead, sub, watcher, auditor].map(async (agentId) => h.newSeat(user, agentId)),
  );
  await h.newLine(user, leadSeat, subSeat, 'delegate');
  await h.newLine(user, watcherSeat, leadSeat, 'observe');
  await h.newLine(user, watcherSeat, subSeat, 'observe');
  await h.newLine(user, auditorSeat, leadSeat, 'observe');
  return { user, accountId, lead, sub, watcher, auditor };
};

const sessionOf = async (
  world: World,
  fields: Partial<Parameters<typeof Session.create>[0]> & { agentId: number },
): Promise<string> =>
  (
    await Session.create({
      id: crypto.randomUUID(),
      userId: world.user,
      accountId: world.accountId,
      ...fields,
    })
  ).id;

const treeOf = async (world: World, rootId: string): Promise<Array<SessionTreeEntry>> => {
  const response = await h.api(world.user, 'GET', `/api/v1/sessions/${rootId}/tree`);
  expect(response.status).toBe(200);
  return (response.json as Array<unknown>).map((entry) => v.parse(SessionTreeEntrySchema, entry));
};

const entryOf = (tree: Array<SessionTreeEntry>, id: string): SessionTreeEntry => {
  const found = tree.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`session ${id} is not in the tree`);
  return found;
};

describe('the observers of a session tree', () => {
  test('come with their own tree, who they watch, how they are doing and their suggestion counts [Medium] catches an observer shown on another tree, a suggestion count taken from the wrong tree or session, a look that reads idle or a failed look that reads fine, or a paused observer shown running', async () => {
    const world = await worldOf();
    const rootA = await sessionOf(world, { agentId: world.lead });
    const childA = await sessionOf(world, { agentId: world.sub, parentSessionId: rootA });
    const rootB = await sessionOf(world, { agentId: world.lead });
    const watcherSession = await sessionOf(world, { agentId: world.watcher, mode: 'observe' });
    const auditorSession = await sessionOf(world, { agentId: world.auditor, mode: 'observe' });
    const watcherRow = await saveObserverSession(
      { userId: world.user, observerAgentId: world.watcher, rootSessionId: rootA },
      watcherSession,
    );
    await saveObserverSession(
      { userId: world.user, observerAgentId: world.auditor, rootSessionId: rootB },
      auditorSession,
    );
    await recordSuggestion(watcherRow, childA, 'first');
    await recordSuggestion(watcherRow, childA, 'second');
    await recordSuggestion(watcherRow, rootA, 'third');
    await sequelize.query(
      `UPDATE "observerSuggestions" SET "createdAt" = now() - interval '1 hour' WHERE "text" = 'first'`,
    );
    await Session.update({ paused: true, ownerHold: true }, { where: { id: watcherSession } });
    await Run.create({
      runId: crypto.randomUUID(),
      sessionId: watcherSession,
      userId: world.user,
      startedAt: new Date(Date.now() - 2000),
      endedAt: new Date(Date.now() - 1000),
      outcome: 'failed',
      error: 'the look failed',
      reply: '',
    });

    const treeA = await treeOf(world, rootA);
    expect(entryOf(treeA, rootA).observers).toEqual([
      {
        sessionId: watcherSession,
        agentId: world.watcher,
        agentName: 'Watcher',
        watches: [world.lead, world.sub].toSorted((first, second) => first - second),
        state: 'idle',
        pause: 'paused',
        hold: { owner: true, agentHold: false, agentId: null, stopped: false },
        lastOutcome: 'failed',
        lastRunAt: expect.any(String) as string,
        suggestions: 3,
        earlierSuggestions: 1,
      },
    ]);
    expect(entryOf(treeA, childA).observers).toEqual([]);
    expect(treeA.map((entry) => [entry.id, entry.suggestionsReceived])).toEqual([
      [rootA, 1],
      [childA, 2],
    ]);

    const treeB = await treeOf(world, rootB);
    expect(entryOf(treeB, rootB).observers.map((observer) => observer.agentName)).toEqual([
      'Auditor',
    ]);
    expect(entryOf(treeB, rootB).observers[0]).toMatchObject({
      state: 'idle',
      pause: 'none',
      lastOutcome: null,
      suggestions: 0,
    });
  });

  test("sit on the session that took over a handed-off root, and not on the retired one [Medium] catches a panel that draws the successor's tree with no observers after a hand-off of its root", async () => {
    const world = await worldOf();
    const root = await sessionOf(world, { agentId: world.lead });
    const successor = await sessionOf(world, { agentId: world.lead });
    await Session.update(
      { replacedBySessionId: successor, retired: true },
      { where: { id: root } },
    );
    const observerSession = await sessionOf(world, { agentId: world.watcher, mode: 'observe' });
    await saveObserverSession(
      { userId: world.user, observerAgentId: world.watcher, rootSessionId: root },
      observerSession,
    );
    expect(entryOf(await treeOf(world, successor), successor).observers).toHaveLength(1);
    expect(entryOf(await treeOf(world, root), root).observers).toEqual([]);
  });

  test("reach an open panel live: a suggestion, an observer's pause, and a new observer session each push the tree's entry [Medium] catches an open panel left showing the old suggestion count, looking state or observer session until a reload", async () => {
    const world = await worldOf();
    const root = await sessionOf(world, { agentId: world.lead });
    const child = await sessionOf(world, { agentId: world.sub, parentSessionId: root });
    const firstSession = await sessionOf(world, { agentId: world.watcher, mode: 'observe' });
    const key = { userId: world.user, observerAgentId: world.watcher, rootSessionId: root };
    await saveObserverSession(key, firstSession);
    const socket = h.connect(world.user);
    await socket.opened;
    try {
      const pushOf = async (
        within: (entry: SessionTreeEntry) => boolean,
      ): Promise<SessionTreeEntry> =>
        v.parse(
          SessionTreeEntrySchema,
          (
            (await socket.next(
              (message) =>
                message.type === 'rowUpdated' &&
                message.kind === 'session' &&
                message.row.id === root &&
                within(message.row as SessionTreeEntry),
            )) as { row: unknown }
          ).row,
        );

      const { suggest } = suggestOps(
        { userId: world.user, sessionId: firstSession, agentId: world.watcher },
        async () => undefined,
      );
      if (suggest === undefined) throw new Error('suggestOps gave no suggest');
      await suggest(child, 'look at this');
      const afterSuggestion = await pushOf((entry) => entry.observers[0]?.suggestions === 1);
      expect(afterSuggestion.observers[0]?.sessionId).toBe(firstSession);
      await socket.next(
        (message) =>
          message.type === 'rowUpdated' &&
          message.kind === 'session' &&
          message.row.id === child &&
          message.row.suggestionsReceived === 1,
      );

      const { publishSessionUpdated } = await import('../modules/sessions/sessions');
      await Session.update({ paused: true, ownerHold: true }, { where: { id: firstSession } });
      publishSessionUpdated(world.user, firstSession);
      await pushOf((entry) => entry.observers[0]?.pause === 'paused');

      const secondSession = await sessionOf(world, { agentId: world.watcher, mode: 'observe' });
      await saveObserverSession(key, secondSession);
      const { publishObserversChanged } = await import('../modules/sessions/sessions');
      publishObserversChanged(world.user, root);
      const rolled = await pushOf((entry) => entry.observers[0]?.sessionId === secondSession);
      expect(rolled.observers[0]).toMatchObject({ suggestions: 1, earlierSuggestions: 1 });
    } finally {
      await socket.close();
    }
  });
});
