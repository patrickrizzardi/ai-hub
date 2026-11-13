import { expect } from 'bun:test';
import { newAccount, newAgent, newSession, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 103 (hostCommands, the audit log of host access), over two users from before it, each
 * with an agent and a session. High tier (migration; data integrity, secrets): the constraints are
 * what keep a command from being logged under another user's agent or session, a finished command
 * from reading as running (and the reverse), a log line from outgrowing the 256 KiB cap, and the log
 * from vanishing with a session. A pure add: no row is lost or rewritten, which the chain's
 * judgement of the up shows with no declaration here.
 */

interface Owner {
  user: number;
  agent: number;
  session: string;
}

const mine: Owner = { user: 0, agent: 0, session: '' };
const theirs: Owner = { user: 0, agent: 0, session: '' };

const seedOwner = async (
  db: Parameters<NonNullable<Step['seed']>>[0],
  into: Owner,
): Promise<void> => {
  into.user = await newUser(db);
  into.agent = await newAgent(db, into.user);
  into.session = await newSession(db, {
    accountId: await newAccount(db, into.user),
    userId: into.user,
  });
};

// A running admin command of the owner; the columns a test changes come through `columns`.
const insertRunning = (columns: string, values: string): string =>
  `INSERT INTO "hostCommands" ("userId", "agentId", "sessionId", "level", "status", ${columns})
   VALUES ($1, $2, $3, 'admin', 'running', ${values})`;

const MAX_BYTES = 256 * 1024;

const step: Step = {
  seed: async (db) => {
    await seedOwner(db, mine);
    await seedOwner(db, theirs);
  },

  // Bug caught: rows made at migrate time; a command logged under another user's agent or session
  // (their log would show it); a level or status outside the vocabulary; a finished command still
  // reading as running, or a running one with an end; a command with neither probe nor command; an
  // server or grant id that is zero or negative; output past 256 KiB of UTF-8 bytes (a multi-byte text can be
  // under the cap in characters and over it in bytes) or truncated with no output; an agent's or a
  // session's delete that deletes the log line or nulls the user, or a user's delete that leaves
  // the log.
  afterUp: async (db) => {
    expect(await db.count('SELECT count(*)::int AS "n" FROM "hostCommands"')).toBe(0);
    const own = [mine.user, mine.agent, mine.session];
    await db.probe(async (probeQuery) => {
      const running = insertRunning('"command"', `'uptime'`);
      expect(await probeQuery.refusal(running, own)).toBeNull();
      expect(await probeQuery.refusal(running, [mine.user, theirs.agent, mine.session])).toBe(
        'hostCommands_agent_fkey',
      );
      expect(await probeQuery.refusal(running, [mine.user, mine.agent, theirs.session])).toBe(
        'hostCommands_session_fkey',
      );
      expect(await probeQuery.refusal(insertRunning('"probe"', `NULL`), own)).toBe(
        'hostCommands_what_check',
      );
      expect(
        await probeQuery.refusal(
          `INSERT INTO "hostCommands" ("userId", "level", "status", "probe")
           VALUES ($1, 'root', 'running', 'df')`,
          [mine.user],
        ),
      ).toBe('hostCommands_level_check');
      expect(
        await probeQuery.refusal(
          `INSERT INTO "hostCommands" ("userId", "level", "status", "probe", "finishedAt")
           VALUES ($1, 'observe', 'paused', 'df', now())`,
          [mine.user],
        ),
      ).toBe('hostCommands_status_check');
      const named = `INSERT INTO "hostCommands" ("userId", "level", "status", "probe", "serverId", "grantId")
                     VALUES ($1, 'observe', 'running', 'df', $2, $3)`;
      expect(await probeQuery.refusal(named, [mine.user, 4, 5])).toBeNull();
      expect(await probeQuery.refusal(named, [mine.user, null, null])).toBeNull();
      expect(await probeQuery.refusal(named, [mine.user, 0, 5])).toBe(
        'hostCommands_serverId_check',
      );
      expect(await probeQuery.refusal(named, [mine.user, 4, -1])).toBe(
        'hostCommands_grantId_check',
      );

      const finish = `UPDATE "hostCommands" SET "status" = $2, "finishedAt" = $3 WHERE "userId" = $1`;
      expect(await probeQuery.refusal(finish, [mine.user, 'done', null])).toBe(
        'hostCommands_finished_check',
      );
      expect(await probeQuery.refusal(finish, [mine.user, 'running', new Date()])).toBe(
        'hostCommands_finished_check',
      );
      expect(await probeQuery.refusal(finish, [mine.user, 'detachedPending', new Date()])).toBe(
        'hostCommands_finished_check',
      );
      expect(await probeQuery.refusal(finish, [mine.user, 'interrupted', new Date()])).toBeNull();

      const output = `UPDATE "hostCommands" SET "output" = $2, "truncated" = $3 WHERE "userId" = $1`;
      expect(await probeQuery.refusal(output, [mine.user, 'a'.repeat(MAX_BYTES), true])).toBeNull();
      expect(await probeQuery.refusal(output, [mine.user, 'a'.repeat(MAX_BYTES + 1), true])).toBe(
        'hostCommands_output_check',
      );
      // 131073 two-byte characters: under the cap counted in characters, over it in bytes
      expect(
        await probeQuery.refusal(output, [mine.user, 'é'.repeat(MAX_BYTES / 2 + 1), true]),
      ).toBe('hostCommands_output_check');
      expect(await probeQuery.refusal(output, [mine.user, null, true])).toBe(
        'hostCommands_truncated_check',
      );
    });

    await db.probe(async (probeQuery) => {
      const id = await probeQuery.id(insertRunning('"command"', `'uptime'`), own);
      await probeQuery.rows(`DELETE FROM "sessions" WHERE "id" = $1`, [mine.session]);
      await probeQuery.rows(`DELETE FROM "agents" WHERE "id" = $1`, [mine.agent]);
      expect(
        await probeQuery.one(
          `SELECT "userId", "agentId", "sessionId" FROM "hostCommands" WHERE "id" = $1`,
          [id],
        ),
      ).toEqual({ userId: mine.user, agentId: null, sessionId: null });
      await probeQuery.rows(`DELETE FROM "users" WHERE "id" = $1`, [mine.user]);
      expect(await probeQuery.count('SELECT count(*)::int AS "n" FROM "hostCommands"')).toBe(0);
    });
  },

  // Bug caught: a rollback that leaves the table behind.
  afterDown: async (db) => {
    expect(await db.rows(`SELECT to_regclass('"hostCommands"') AS "t"`)).toEqual([{ t: null }]);
  },
};

export default step;
