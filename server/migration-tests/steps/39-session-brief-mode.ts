import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 39 (a third session mode, 'brief'), over a session in 'work' that is turned to 'brief'
 * once the up admits it, so the reverse pass's down meets a brief session.
 */

let session = '';

const setMode = async (q: Queries, mode: string): Promise<string | null> =>
  q.refusal(`UPDATE "sessions" SET "mode" = $1 WHERE "id" = $2`, [mode, session]);

const modeOf = async (q: Queries): Promise<unknown> =>
  (await q.one(`SELECT "mode" FROM "sessions" WHERE "id" = $1`, [session]))['mode'];

const step: Step = {
  declares: {
    constraints: { 'sessions.sessions_mode_check': "admits 'brief' beside 'work' and 'consult'" },
  },

  seed: async (db) => {
    const user = await newUser(db, 'brief');
    session = await newSession(db, { accountId: await newAccount(db, user), userId: user });
    expect(await setMode(db, 'brief')).toBe('sessions_mode_check');
  },

  // Bug caught: the widened check still refusing 'brief', or admitting a mode that is none of the
  // three. The session stays in 'brief' for the down to meet.
  afterUp: async (db) => {
    expect(await setMode(db, 'other')).toBe('sessions_mode_check');
    expect(await setMode(db, 'brief')).toBeNull();
    expect(await modeOf(db)).toBe('brief');
  },

  // Bug caught: a down that fails on a brief session (narrowing the check before rewriting the
  // row), deletes it, or leaves 'brief' admitted.
  afterDown: async (db) => {
    expect(await modeOf(db)).toBe('work');
    expect(await setMode(db, 'brief')).toBe('sessions_mode_check');
  },
};

export default step;
