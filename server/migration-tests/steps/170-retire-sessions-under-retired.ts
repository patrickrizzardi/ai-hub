import { expect } from 'bun:test';
import { newAccount, newAgent, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = {
  retiredLead: '',
  child: '',
  grandchild: '',
  handRetiredChild: '',
  belowHandRetired: '',
  handedOver: '',
  belowHandedOver: '',
  liveLead: '',
  liveLeadChild: '',
  predecessor: '',
  successor: '',
  successorWorker: '',
  predecessorObserver: '',
  deadPredecessor: '',
  deadSuccessor: '',
  deadChainObserver: '',
  deadChainRolledOverObserver: '',
  liveChatObserver: '',
  handRetiredObserverOfLive: '',
  otherUserLead: '',
  otherUserChild: '',
};

const stateOf = `SELECT "retired", "updatedAt" FROM "sessions" WHERE "id" = $1`;

const step: Step = {
  declares: {
    columns: {
      'sessions.retired': 'live sessions under retired ones are retired, as the cascade does',
    },
  },

  seed: async (db) => {
    const user = await newUser(db, 'retire-under');
    const account = await newAccount(db, user);
    const make = async ({
      parent = null,
      extra = '',
    }: { parent?: string | null; extra?: string } = {}): Promise<string> => {
      const id = await newSession(db, { accountId: account, userId: user });
      await db.rows(
        `UPDATE "sessions" SET "parentSessionId" = $2 ${extra}, "updatedAt" = '2026-01-01'
         WHERE "id" = $1`,
        [id, parent],
      );
      return id;
    };
    const observe = async (chat: string, extra = ''): Promise<string> => {
      const observer = await make({ extra: `, "mode" = 'observe' ${extra}` });
      const agent = await newAgent(db, user, `observer ${observer}`);
      await db.rows(
        `INSERT INTO "observerSessions" ("userId", "observerAgentId", "rootSessionId", "sessionId")
         VALUES ($1, $2, $3, $4)`,
        [user, agent, chat, observer],
      );
      return observer;
    };
    const handOff = async (from: string, to: string): Promise<void> => {
      await db.rows(`UPDATE "sessions" SET "replacedBySessionId" = $2 WHERE "id" = $1`, [from, to]);
      await db.rows(`UPDATE "sessions" SET "replacesSessionId" = $2 WHERE "id" = $1`, [to, from]);
    };
    fixture.retiredLead = await make({ extra: ', "retired" = true' });
    fixture.child = await make({ parent: fixture.retiredLead });
    fixture.grandchild = await make({ parent: fixture.child });
    fixture.handRetiredChild = await make({
      parent: fixture.retiredLead,
      extra: ', "retired" = true',
    });
    fixture.belowHandRetired = await make({ parent: fixture.handRetiredChild });
    fixture.handedOver = await make({
      parent: fixture.retiredLead,
      extra: ', "handedOver" = true',
    });
    fixture.belowHandedOver = await make({ parent: fixture.handedOver });
    fixture.liveLead = await make();
    fixture.liveLeadChild = await make({ parent: fixture.liveLead });

    fixture.predecessor = await make({ extra: ', "retired" = true' });
    fixture.successor = await make();
    await handOff(fixture.predecessor, fixture.successor);
    fixture.successorWorker = await make({ parent: fixture.successor });
    fixture.predecessorObserver = await observe(fixture.predecessor);

    fixture.deadPredecessor = await make({ extra: ', "retired" = true' });
    fixture.deadSuccessor = await make({ extra: ', "retired" = true' });
    await handOff(fixture.deadPredecessor, fixture.deadSuccessor);
    fixture.deadChainObserver = await observe(fixture.deadPredecessor);
    fixture.deadChainRolledOverObserver = await make({ extra: `, "mode" = 'observe'` });

    fixture.liveChatObserver = await observe(fixture.liveLead);
    fixture.handRetiredObserverOfLive = await observe(fixture.liveLead, ', "retired" = true');

    const other = await newUser(db, 'retire-under-other');
    const otherAccount = await newAccount(db, other);
    fixture.otherUserLead = await newSession(db, { accountId: otherAccount, userId: other });
    fixture.otherUserChild = await newSession(db, { accountId: otherAccount, userId: other });
    await db.rows(`UPDATE "sessions" SET "retired" = true WHERE "id" = $1`, [
      fixture.otherUserLead,
    ]);
    await db.rows(`UPDATE "sessions" SET "parentSessionId" = $2 WHERE "id" = $1`, [
      fixture.otherUserChild,
      fixture.otherUserLead,
    ]);
  },

  afterUp: async (db) => {
    const retired = async (id: string): Promise<boolean> =>
      (await db.one(stateOf, [id]))['retired'] === true;
    const expected: Array<[string, boolean]> = [
      [fixture.retiredLead, true],
      [fixture.child, true],
      [fixture.grandchild, true],
      [fixture.handRetiredChild, true],
      [fixture.belowHandRetired, true],
      [fixture.handedOver, false],
      [fixture.belowHandedOver, false],
      [fixture.liveLead, false],
      [fixture.liveLeadChild, false],
      [fixture.successor, false],
      [fixture.successorWorker, false],
      [fixture.predecessorObserver, false],
      [fixture.deadChainObserver, true],
      [fixture.deadChainRolledOverObserver, true],
      [fixture.liveChatObserver, false],
      [fixture.handRetiredObserverOfLive, true],
      [fixture.otherUserLead, true],
      [fixture.otherUserChild, true],
    ];
    expect(await Promise.all(expected.map(async ([id]) => retired(id)))).toEqual(
      expected.map(([, isRetired]) => isRetired),
    );
    const { updatedAt } = await db.one(stateOf, [fixture.grandchild]);
    expect((updatedAt as Date).toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "retireBackfilledUnderRetired" WHERE "sessionId" = ANY($1::uuid[])`,
        [
          [
            fixture.child,
            fixture.grandchild,
            fixture.belowHandRetired,
            fixture.deadChainObserver,
            fixture.deadChainRolledOverObserver,
            fixture.otherUserChild,
          ],
        ],
      ),
    ).toBe(6);
  },

  afterDown: async (db) => {
    const retired = async (id: string): Promise<boolean> =>
      (await db.one(stateOf, [id]))['retired'] === true;
    expect(
      await Promise.all(
        [
          fixture.retiredLead,
          fixture.child,
          fixture.grandchild,
          fixture.handRetiredChild,
          fixture.belowHandRetired,
          fixture.deadChainObserver,
          fixture.deadChainRolledOverObserver,
          fixture.handRetiredObserverOfLive,
          fixture.otherUserLead,
          fixture.otherUserChild,
        ].map(retired),
      ),
    ).toEqual([true, false, false, true, false, false, false, true, true, false]);
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."tables"
          WHERE "table_name" = 'retireBackfilledUnderRetired'`,
      ),
    ).toBe(0);
  },
};

export default step;
