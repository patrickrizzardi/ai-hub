import { expect } from 'bun:test';
import { newAccount, newProject, newSession, newUser } from '../seeds';
import type { Step } from '../step';

const owner = { user: 0, project: 0, session: '' };
const stranger = { user: 0, session: '' };

const insertWatch = (columns: string, values: string): string =>
  `INSERT INTO "ciRunWatches" ("userId", "sessionId", "projectId", "repositorySlug", ${columns})
   VALUES ($1, $2, $3, 'owner/repository', ${values})`;

const step: Step = {
  seed: async (db) => {
    owner.user = await newUser(db, 'run watch owner');
    owner.project = await newProject(db, owner.user, 'run watch project');
    owner.session = await newSession(db, {
      accountId: await newAccount(db, owner.user),
      userId: owner.user,
    });
    stranger.user = await newUser(db, 'run watch stranger');
    stranger.session = await newSession(db, {
      accountId: await newAccount(db, stranger.user),
      userId: stranger.user,
    });
  },
  afterUp: async (db) => {
    const own = [owner.user, owner.session, owner.project];
    await db.probe(async (probeQuery) => {
      const byRun = insertWatch('"runId"', '42');
      expect(await probeQuery.refusal(byRun, own)).toBeNull();
      expect(await probeQuery.refusal(byRun, own)).toBe('ciRunWatches_sessionRun');
      expect(await probeQuery.refusal(insertWatch('"runId"', '43'), own)).toBeNull();
      expect(
        await probeQuery.refusal(insertWatch('"workflow", "branch"', `'deploy.yml', 'main'`), own),
      ).toBeNull();
      expect(
        await probeQuery.refusal(insertWatch('"workflow", "branch"', `'deploy.yml', 'main'`), own),
      ).toBeNull();
      expect(await probeQuery.refusal(insertWatch('"workflow"', `'deploy.yml'`), own)).toBe(
        'ciRunWatches_named_check',
      );
      expect(await probeQuery.refusal(byRun, [owner.user, stranger.session, owner.project])).toBe(
        'ciRunWatches_session_fkey',
      );
    });
  },

  afterDown: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.tables WHERE table_name = 'ciRunWatches'`,
      ),
    ).toBe(0);
  },
};

export default step;
