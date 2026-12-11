import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 160 (gitApprovals.merge from a boolean to 'always' | 'gated' | 'never'), over projects
 * holding each old value. High tier (it rewrites the switch deciding whether an agent's merge waits
 * for the owner): true must come out 'gated', never 'never' (a merge running unasked); false 'never';
 * the other five switches untouched; the down must put every project on a boolean the older code
 * reads, 'never' the only one that stops asking.
 */

const fixture = { owner: 0, waiting: 0, running: 0 };

const OTHERS = {
  push: true,
  prCreate: false,
  issueCreate: true,
  worktreeRemove: false,
  workflowDispatch: true,
};

const newProject = async (q: Queries, name: string): Promise<number> =>
  q.id(
    `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [fixture.owner, name, `/workspaces/${crypto.randomUUID()}`],
  );

const approvalsOf = async (q: Queries, id: number): Promise<unknown> =>
  (await q.one(`SELECT "gitApprovals" FROM "projects" WHERE "id" = $1`, [id]))['gitApprovals'];

const setApprovals = async (q: Queries, id: number, value: unknown): Promise<string | null> =>
  q.refusal(`UPDATE "projects" SET "gitApprovals" = $1::jsonb WHERE "id" = $2`, [
    JSON.stringify(value),
    id,
  ]);

const step: Step = {
  declares: {
    columns: {
      'projects.gitApprovals':
        'merge is rewritten in every row (true to "gated", false to "never"), and the column default has merge "gated"',
    },
    constraints: {
      'projects.projects_gitApprovals_check':
        'redefined: merge one of "always", "gated", "never", the other five keys booleans',
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.waiting = await newProject(db, 'Waiting');
    fixture.running = await newProject(db, 'Running');
    await setApprovals(db, fixture.waiting, { ...OTHERS, merge: true });
    await setApprovals(db, fixture.running, { ...OTHERS, merge: false });
  },

  // Bug caught: an existing project that waited for merges coming out 'never'; a switch
  // flipped or lost besides merge; a new project not starting 'gated'; a merge value the gate
  // cannot read (a boolean, an unknown string, a missing key) let in.
  afterUp: async (db) => {
    expect(await approvalsOf(db, fixture.waiting)).toEqual({ ...OTHERS, merge: 'gated' });
    expect(await approvalsOf(db, fixture.running)).toEqual({ ...OTHERS, merge: 'never' });
    await db.probe(async (q) => {
      const made = await newProject(q, 'New');
      expect(await approvalsOf(q, made)).toEqual({
        push: false,
        prCreate: false,
        issueCreate: false,
        merge: 'gated',
        worktreeRemove: true,
        workflowDispatch: true,
      });
      const refused = 'projects_gitApprovals_check';
      const { merge: _omitted, ...withoutMerge } = { ...OTHERS, merge: 'x' };
      expect([
        await setApprovals(q, made, { ...OTHERS, merge: 'always' }),
        await setApprovals(q, made, { ...OTHERS, merge: 'gated' }),
        await setApprovals(q, made, { ...OTHERS, merge: 'never' }),
        await setApprovals(q, made, { ...OTHERS, merge: true }),
        await setApprovals(q, made, { ...OTHERS, merge: 'sometimes' }),
        await setApprovals(q, made, { ...OTHERS, merge: null }),
        await setApprovals(q, made, withoutMerge),
        await setApprovals(q, made, { ...OTHERS, merge: 'gated', push: 'yes' }),
        await setApprovals(q, made, { ...OTHERS, merge: 'gated', deploy: true }),
      ]).toEqual([null, null, null, refused, refused, refused, refused, refused, refused]);
    });
  },

  // Bug caught: the down leaving a string the older code cannot read, or turning a project that
  // waited ('always', 'gated') into one that merges unasked.
  beforeDown: async (db) => {
    await setApprovals(db, fixture.waiting, { ...OTHERS, merge: 'always' });
  },

  afterDown: async (db) => {
    expect(await approvalsOf(db, fixture.waiting)).toEqual({ ...OTHERS, merge: true });
    expect(await approvalsOf(db, fixture.running)).toEqual({ ...OTHERS, merge: false });
    await db.probe(async (q) => {
      const made = await newProject(q, 'Old');
      expect(await approvalsOf(q, made)).toEqual({
        push: false,
        prCreate: false,
        issueCreate: false,
        merge: true,
        worktreeRemove: true,
        workflowDispatch: true,
      });
      expect(await setApprovals(q, made, { ...OTHERS, merge: 'gated' })).toBe(
        'projects_gitApprovals_check',
      );
    });
  },
};

export default step;
