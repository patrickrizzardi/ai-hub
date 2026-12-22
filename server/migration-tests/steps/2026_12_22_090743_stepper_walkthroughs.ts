import { expect } from 'bun:test';
import { newAccount, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { owner: 0, other: 0, session: '', successor: '' };

const WALKTHROUGH = `INSERT INTO "sessionWalkthroughs"
  ("id", "sessionId", "userId", "sessionIds", "liveSessionId", "agentName", "title", "state",
   "waiting", "steps", "endedAt")
  VALUES ($1, $2, $3, $4::uuid[], $5, 'Tessa', $6, $7, $8, $9::jsonb, $10)`;

const PRESS = `INSERT INTO "walkthroughPresses"
  ("id", "walkthroughId", "sessionId", "stepKey", "kind", "answer", "text", "state", "failure",
   "deliveredAt")
  VALUES (gen_random_uuid(), $1, $2, '1', $3, $4::jsonb, 'The owner pressed Done', $5, $6, $7)`;

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.other = await newUser(db, 'other');
    const account = await newAccount(db, fixture.owner);
    fixture.session = await newSession(db, { accountId: account, userId: fixture.owner });
    fixture.successor = await newSession(db, { accountId: account, userId: fixture.owner });
  },

  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "sessionWalkthroughs"')).toBe(0);
    const { owner, other, session, successor } = fixture;
    interface Insert {
      userId?: number;
      sessionIds?: Array<string>;
      live?: string;
      title?: string;
      state?: string;
      waiting?: boolean;
      steps?: string;
      endedAt?: Date | null;
    }
    const insert = (id: string, fields: Insert): Array<unknown> => [
      id,
      session,
      fields.userId ?? owner,
      fields.sessionIds ?? [session],
      fields.live ?? session,
      fields.title ?? 'GitHub token',
      fields.state ?? 'live',
      fields.waiting ?? false,
      fields.steps ?? '[]',
      fields.endedAt ?? null,
    ];
    const liveId = crypto.randomUUID();
    await db.probe(async (q) => {
      const refusal = async (
        fields: Insert,
        id: string = crypto.randomUUID(),
      ): Promise<string | null> => q.refusal(WALKTHROUGH, insert(id, fields));
      expect(await refusal({ userId: other })).toBe('sessionWalkthroughs_session_fkey');
      expect(await refusal({}, liveId)).toBeNull();
      expect(await refusal({})).toBe('sessionWalkthroughs_one_live');
      expect(await refusal({ state: 'ended', endedAt: new Date() })).toBeNull();
      expect(await refusal({ state: 'ended' })).toBe('sessionWalkthroughs_ended_check');
      expect(
        await refusal({ endedAt: new Date(), live: successor, sessionIds: [session, successor] }),
      ).toBe('sessionWalkthroughs_ended_check');
      expect(await refusal({ live: successor, sessionIds: [session, successor] })).toBeNull();
      expect(await refusal({ live: successor })).toBe('sessionWalkthroughs_sessionIds_check');
      expect(await refusal({ state: 'finished', waiting: true, endedAt: new Date() })).toBe(
        'sessionWalkthroughs_waiting_check',
      );
      expect(await refusal({ state: 'paused', endedAt: new Date() })).toBe(
        'sessionWalkthroughs_state_check',
      );
      expect(await refusal({ title: '' })).toBe('sessionWalkthroughs_title_check');
      expect(await refusal({ steps: '{}' })).toBe('sessionWalkthroughs_steps_check');

      interface Press {
        answer?: string | null;
        state?: string;
        failure?: string | null;
        deliveredAt?: Date | null;
      }
      const press = async (kind: string, fields: Press = {}): Promise<string | null> =>
        q.refusal(PRESS, [
          liveId,
          session,
          kind,
          fields.answer ?? null,
          fields.state ?? 'queued',
          fields.failure ?? null,
          fields.deliveredAt ?? null,
        ]);
      expect(await press('done')).toBeNull();
      expect(await press('answer', { answer: '{"picked":0,"text":null}' })).toBeNull();
      expect(await press('answer')).toBe('walkthroughPresses_answer_check');
      expect(await press('done', { answer: '{"picked":0,"text":null}' })).toBe(
        'walkthroughPresses_answer_check',
      );
      expect(await press('stuck')).toBe('walkthroughPresses_kind_check');
      expect(await press('skip', { state: 'failed' })).toBe('walkthroughPresses_failure_check');
      expect(await press('skip', { state: 'failed', failure: 'x' })).toBeNull();
      expect(await press('skip', { state: 'delivered' })).toBe(
        'walkthroughPresses_delivered_check',
      );
      expect(await press('skip', { state: 'delivered', deliveredAt: new Date() })).toBeNull();
      expect(await press('skip', { state: 'sent' })).toBe('walkthroughPresses_state_check');

      await q.rows(`DELETE FROM "sessionWalkthroughs" WHERE "id" = $1`, [liveId]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "walkthroughPresses"')).toBe(0);
      await q.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [session]);
      expect(await q.count('SELECT count(*)::int AS "n" FROM "sessionWalkthroughs"')).toBe(0);
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables
          WHERE table_name IN ('sessionWalkthroughs', 'walkthroughPresses')`,
      ),
    ).toBe(0);
  },
};

export default step;
