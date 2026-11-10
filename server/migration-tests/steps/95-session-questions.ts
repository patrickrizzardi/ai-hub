import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 95 (sessionQuestions: an agent's questions to the owner), over a session from before
 * it. High tier (migration; data integrity): the constraints are what keep a question in one user's
 * session from being another's, a session from holding two open questions (the agent asks one at a
 * time, and the answer route trusts there is one waiter per open question), an answer from standing
 * on a question that is not answered, a closed question from having no close time, options from
 * breaking the 2-to-4 rule, and a deleted session from leaving its questions behind. A pure add: no
 * row is lost or rewritten, which the chain's judgement of the up shows with no declaration here.
 */

const fixture = { owner: 0, other: 0, session: '' };

const QUESTION = `INSERT INTO "sessionQuestions"
  ("id", "sessionId", "userId", "agentName", "kind", "text", "options", "state", "answer", "closedAt")
  VALUES (gen_random_uuid(), $1, $2, 'planner', $3, 'Which?', $4::jsonb, $5, $6::jsonb, $7)`;

const TWO = JSON.stringify(['a', 'b']);
const ANSWER = JSON.stringify({ picked: [0], text: null });

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    const account = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.owner });
  },

  // Bug caught: questions made at migrate time, a question filed in a session under another user, a
  // second open question in one session, an answer on a question that is not answered (or an
  // answered one with none), a closed question with no close time or an open one with one, options
  // outside 2 to 4 or on an open question, an unknown kind or state, or a session's delete that
  // leaves its questions.
  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "sessionQuestions"')).toBe(0);
    const { owner, other, session } = fixture;
    const now = new Date();
    await db.probe(async (q) => {
      expect(await q.refusal(QUESTION, [session, other, 'choice', TWO, 'open', null, null])).toBe(
        'sessionQuestions_session_fkey',
      );
      expect(await q.refusal(QUESTION, [session, owner, 'choice', TWO, 'open', null, null])).toBe(
        null,
      );
      expect(await q.refusal(QUESTION, [session, owner, 'open', '[]', 'open', null, null])).toBe(
        'sessionQuestions_one_open',
      );
      expect(
        await q.refusal(QUESTION, [session, owner, 'choice', TWO, 'expired', ANSWER, now]),
      ).toBe('sessionQuestions_answer_check');
      expect(
        await q.refusal(QUESTION, [session, owner, 'choice', TWO, 'answered', null, now]),
      ).toBe('sessionQuestions_answer_check');
      expect(await q.refusal(QUESTION, [session, owner, 'choice', TWO, 'ended', null, null])).toBe(
        'sessionQuestions_closed_check',
      );
      expect(
        await q.refusal(QUESTION, [session, owner, 'choice', '["a"]', 'ended', null, now]),
      ).toBe('sessionQuestions_options_check');
      const five = JSON.stringify(['a', 'b', 'c', 'd', 'e']);
      expect(await q.refusal(QUESTION, [session, owner, 'multi', five, 'ended', null, now])).toBe(
        'sessionQuestions_options_check',
      );
      expect(await q.refusal(QUESTION, [session, owner, 'open', TWO, 'ended', null, now])).toBe(
        'sessionQuestions_options_check',
      );
      expect(await q.refusal(QUESTION, [session, owner, 'poll', TWO, 'ended', null, now])).toBe(
        'sessionQuestions_kind_check',
      );
      expect(await q.refusal(QUESTION, [session, owner, 'choice', TWO, 'gone', null, now])).toBe(
        'sessionQuestions_state_check',
      );
      expect(
        await q.refusal(QUESTION, [session, owner, 'choice', TWO, 'answered', ANSWER, now]),
      ).toBeNull();
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "sessionQuestions"')).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table behind.
  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables
          WHERE table_name = 'sessionQuestions'`,
      ),
    ).toBe(0);
  },
};

export default step;
