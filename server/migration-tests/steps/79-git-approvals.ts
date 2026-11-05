import { expect } from 'bun:test';
import type { Db, Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 79 (projects.gitApprovals, one switch per gated git action, in place of
 * projects.gitApproval), over one project on 'ask' and one on 'auto'. High tier (a migration that
 * rewrites a setting deciding whether an agent's push or merge waits for the owner): a project
 * that came out of it waiting for less than it did before would let agents' git actions run
 * without the approval the owner had asked for.
 */

const fixture = { owner: 0, ask: 0, auto: 0, mixed: 0 };

const ALL_ON = { push: true, prCreate: true, issueCreate: true, merge: true, worktreeRemove: true };
const ALL_OFF = {
  push: false,
  prCreate: false,
  issueCreate: false,
  merge: false,
  worktreeRemove: false,
};

const newProject = async (q: Queries, name: string): Promise<number> =>
  q.id(
    `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [fixture.owner, name, `/workspaces/${crypto.randomUUID()}`],
  );

const approvalsOf = async (db: Db, id: number): Promise<unknown> =>
  (await db.one(`SELECT "gitApprovals" FROM "projects" WHERE "id" = $1`, [id]))['gitApprovals'];

const switchOf = async (db: Db, id: number): Promise<unknown> =>
  (await db.one(`SELECT "gitApproval" FROM "projects" WHERE "id" = $1`, [id]))['gitApproval'];

const setApprovals = async (q: Queries, value: string): Promise<string | null> =>
  q.refusal(`UPDATE "projects" SET "gitApprovals" = $1::jsonb WHERE "id" = $2`, [
    value,
    fixture.ask,
  ]);

const columns = async (db: Db): Promise<Array<string>> =>
  (
    await db.rows(
      `SELECT "column_name" FROM "information_schema"."columns"
        WHERE "table_name" = 'projects' AND "column_name" IN ('gitApproval', 'gitApprovals')`,
    )
  ).map((row) => String(row['column_name']));

const step: Step = {
  declares: {
    columns: {
      'projects.gitApproval':
        'replaced by projects.gitApprovals: ask turns every switch on, auto every switch off',
    },
    constraints: {
      'projects.projects_gitApproval_check': 'goes with projects.gitApproval',
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.ask = await newProject(db, 'Asks');
    fixture.auto = await newProject(db, 'Runs');
    await db.rows(`UPDATE "projects" SET "gitApproval" = 'auto' WHERE "id" = $1`, [fixture.auto]);
  },

  // Bug caught: an 'ask' project coming out with any action running at once, or an 'auto' one with
  // any waiting; a new project not on the default (push, pull request and issue at once, a merge
  // and a removal that loses work waiting); the old column left behind; a shape the gate cannot
  // read (a key missing, an extra key, a string for a boolean, a list) let in.
  afterUp: async (db) => {
    expect(await approvalsOf(db, fixture.ask)).toEqual(ALL_ON);
    expect(await approvalsOf(db, fixture.auto)).toEqual(ALL_OFF);
    expect(await columns(db)).toEqual(['gitApprovals']);
    await db.probe(async (q) => {
      const made = await newProject(q, 'New');
      expect(
        (await q.one(`SELECT "gitApprovals" FROM "projects" WHERE "id" = $1`, [made]))[
          'gitApprovals'
        ],
      ).toEqual({
        push: false,
        prCreate: false,
        issueCreate: false,
        merge: true,
        worktreeRemove: true,
      });
    });
    await db.probe(async (q) => {
      expect([
        await setApprovals(q, JSON.stringify({ ...ALL_ON, push: false })),
        await setApprovals(
          q,
          JSON.stringify({ push: true, prCreate: true, issueCreate: true, merge: true }),
        ),
        await setApprovals(q, JSON.stringify({ ...ALL_ON, deploy: true })),
        await setApprovals(q, JSON.stringify({ ...ALL_ON, merge: 'yes' })),
        await setApprovals(q, JSON.stringify({ ...ALL_ON, merge: null })),
        await setApprovals(q, '[true]'),
        await setApprovals(q, 'true'),
      ]).toEqual([
        null,
        'projects_gitApprovals_check',
        'projects_gitApprovals_check',
        'projects_gitApprovals_check',
        'projects_gitApprovals_check',
        'projects_gitApprovals_check',
        'projects_gitApprovals_check',
      ]);
    });
  },

  // A project with a mixed set, as only the new code can make, so the down shows where it lands.
  beforeDown: async (db) => {
    fixture.mixed = await newProject(db, 'Mixed');
    await db.rows(`UPDATE "projects" SET "gitApprovals" = $1::jsonb WHERE "id" = $2`, [
      JSON.stringify({ ...ALL_OFF, merge: true }),
      fixture.mixed,
    ]);
  },

  // Bug caught: a project that waited for any action coming back on 'auto' (waiting for none), an
  // all-off project not coming back on 'auto', or the new column left behind.
  afterDown: async (db) => {
    expect([
      await switchOf(db, fixture.ask),
      await switchOf(db, fixture.auto),
      await switchOf(db, fixture.mixed),
    ]).toEqual(['ask', 'auto', 'ask']);
    expect(await columns(db)).toEqual(['gitApproval']);
  },
};

export default step;
