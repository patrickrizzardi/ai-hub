import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 68 (tasks.backbrief, the 'accept' session mode and sessions.awaitsAccept), over a card
 * and a session from before it; the session is turned to 'accept' once the up admits it, so the
 * reverse pass's down meets an accept session. Medium tier for the columns: they are written by the
 * hub alone, so what matters is that existing cards read as never briefed and existing sessions as
 * never held for a first accept (one read as held would be locked to accepting), that the check
 * keeps anything but an object out (a reader parses it as one), and that the down takes the columns
 * away. The mode check is the wait's enforcement on the row, so its admit-and-refuse edges are
 * tested as 39's were.
 */

const fixture = { user: 0, card: 0, session: '' };

const setMode = async (q: Queries, mode: string): Promise<string | null> =>
  q.refusal(`UPDATE "sessions" SET "mode" = $1 WHERE "id" = $2`, [mode, fixture.session]);

const modeOf = async (q: Queries): Promise<unknown> =>
  (await q.one(`SELECT "mode" FROM "sessions" WHERE "id" = $1`, [fixture.session]))['mode'];

const sessionColumn = async (q: Queries): Promise<number> =>
  q.count(
    `SELECT count(*)::int AS "n" FROM information_schema.columns
      WHERE table_name = 'sessions' AND column_name = 'awaitsAccept'`,
  );

const step: Step = {
  declares: {
    constraints: { 'sessions.sessions_mode_check': "admits 'accept' beside the other three" },
  },

  seed: async (db) => {
    fixture.user = await newUser(db, 'owner');
    fixture.card = await db.id(`INSERT INTO "tasks" ("userId", "title") VALUES ($1, 'Card')`, [
      fixture.user,
    ]);
    fixture.session = await newSession(db, {
      accountId: await newAccount(db, fixture.user),
      userId: fixture.user,
    });
    expect(await setMode(db, 'accept')).toBe('sessions_mode_check');
  },

  // Bug caught: a default that makes an old card read as briefed, or an old session as held for a
  // first accept; a check that lets a string or
  // an array in where the readers parse an object (or refuses the object they write); the widened
  // mode check still refusing 'accept', or admitting a mode that is none of the four. The session
  // stays in 'accept' for the down to meet.
  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM "tasks" WHERE "id" = $1 AND "backbrief" IS NULL`,
        [fixture.card],
      ),
    ).toBe(1);
    expect(
      (await db.one(`SELECT "awaitsAccept" FROM "sessions" WHERE "id" = $1`, [fixture.session]))[
        'awaitsAccept'
      ],
    ).toBe(false);
    await db.probe(async (q) => {
      const set = async (value: string): Promise<string | null> =>
        q.refusal(`UPDATE "tasks" SET "backbrief" = $1::jsonb WHERE "id" = $2`, [
          value,
          fixture.card,
        ]);
      expect(await set('"text"')).toBe('tasks_backbrief_object');
      expect(await set('[]')).toBe('tasks_backbrief_object');
      expect(await set('{"confirmation": "x", "state": "logged"}')).toBeNull();
    });
    expect(await setMode(db, 'other')).toBe('sessions_mode_check');
    expect(await setMode(db, 'accept')).toBeNull();
    expect(await modeOf(db)).toBe('accept');
  },

  // Bug caught: a rollback that leaves either column or the backbrief check behind; a down that fails on an
  // accept session (narrowing the check before rewriting the row), deletes it, or leaves 'accept'
  // admitted.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'tasks' AND column_name = 'backbrief'`,
      ),
    ).toBe(0);
    expect(await sessionColumn(db)).toBe(0);
    expect(await modeOf(db)).toBe('work');
    expect(await setMode(db, 'accept')).toBe('sessions_mode_check');
  },
};

export default step;
