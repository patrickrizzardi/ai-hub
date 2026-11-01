import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 38 (sessions.grantedHubTools, filled in from each session's stored line context), over
 * two users' sessions whose lineContext holds each kind of block, several, and none.
 */

const DISPATCHER = [
  'mcp__hub__agent_status',
  'mcp__hub__answer_agent',
  'mcp__hub__dispatch_agent',
  'mcp__hub__stop_agent',
  'mcp__hub__wait_for_agents',
];
const ASK = 'mcp__hub__ask_agent';
const CONSULT = 'mcp__hub__consult_agent';

// session -> the kinds of the blocks its lineContext holds, and the tools the up must grant it
const sessions: Array<{ id: string; user: 'a' | 'b'; kinds: Array<string>; tools: Array<string> }> =
  [
    { id: '', user: 'a', kinds: ['delegate'], tools: DISPATCHER },
    { id: '', user: 'a', kinds: ['answer'], tools: DISPATCHER },
    { id: '', user: 'a', kinds: ['ask'], tools: [ASK] },
    { id: '', user: 'a', kinds: ['consult'], tools: [CONSULT] },
    { id: '', user: 'a', kinds: [], tools: [] },
    { id: '', user: 'b', kinds: ['ask', 'consult'], tools: [ASK, CONSULT] },
    {
      id: '',
      user: 'b',
      kinds: ['consult', 'delegate'],
      tools: [...DISPATCHER, CONSULT].toSorted(),
    },
    { id: '', user: 'b', kinds: [], tools: [] },
  ];

const granted = async (q: Queries): Promise<Array<unknown>> =>
  (
    await q.rows(`SELECT "id", "grantedHubTools" FROM "sessions" WHERE "id" = ANY($1::uuid[])`, [
      sessions.map((session) => session.id),
    ])
  )
    .map((row) => [row['id'], row['grantedHubTools']])
    .toSorted(([a], [b]) => String(a).localeCompare(String(b)));

const step: Step = {
  seed: async (db) => {
    const owners = {
      a: await newUser(db, 'tools-a'),
      b: await newUser(db, 'tools-b'),
    };
    const accounts = {
      a: await newAccount(db, owners.a),
      b: await newAccount(db, owners.b),
    };
    for (const session of sessions) {
      session.id = await newSession(db, {
        accountId: accounts[session.user],
        userId: owners[session.user],
      });
      const blocks = session.kinds.map((kind) => ({
        kind,
        title: kind,
        text: `${kind} text`,
        tokens: 3,
      }));
      await db.rows(`UPDATE "sessions" SET "lineContext" = $1::jsonb WHERE "id" = $2`, [
        JSON.stringify(blocks),
        session.id,
      ]);
    }
  },

  // Bug caught: the backfill granting a session a tool its stored blocks did not (or missing one
  // they did): answer not counted as delegate, a session with no blocks granted something, or one
  // user's sessions' blocks granting another user's sessions their tools.
  afterUp: async (db) => {
    expect(await granted(db)).toEqual(
      sessions
        .map((session) => [session.id, session.tools])
        .toSorted(([a], [b]) => String(a).localeCompare(String(b))),
    );
  },

  // Bug caught: a down that leaves the column, or takes a session with it.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "information_schema"."columns"
         WHERE "table_name" = 'sessions' AND "column_name" = 'grantedHubTools'`,
      ),
    ).toBe(0);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "sessions" WHERE "id" = ANY($1::uuid[])`, [
        sessions.map((session) => session.id),
      ]),
    ).toBe(sessions.length);
  },
};

export default step;
