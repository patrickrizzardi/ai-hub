import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 147 (a sixth key, workflowDispatch, in projects.gitApprovals), over a project that
 * already holds its own mix of switches. High tier (a migration that rewrites the settings deciding
 * whether an agent's action waits for the owner): an existing project's other switches must come
 * through unchanged, and workflowDispatch must start on true (waits), never false (runs at once).
 */

const fixture = { owner: 0, mixed: 0 };

const MIXED_BEFORE = {
  push: true,
  prCreate: false,
  issueCreate: true,
  merge: false,
  worktreeRemove: true,
};

const newProject = async (q: Queries, name: string): Promise<number> =>
  q.id(
    `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, now(), now())`,
    [fixture.owner, name, `/workspaces/${crypto.randomUUID()}`],
  );

const approvalsOf = async (q: Queries, id: number): Promise<unknown> =>
  (await q.one(`SELECT "gitApprovals" FROM "projects" WHERE "id" = $1`, [id]))['gitApprovals'];

const setApprovals = async (q: Queries, id: number, value: string): Promise<string | null> =>
  q.refusal(`UPDATE "projects" SET "gitApprovals" = $1::jsonb WHERE "id" = $2`, [value, id]);

const step: Step = {
  declares: {
    columns: {
      'projects.gitApprovals':
        'gains the key workflowDispatch (true) in every row, and the column default gains it',
    },
    constraints: {
      'projects.projects_gitApprovals_check': 'redefined: exactly six keys, each a boolean',
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.mixed = await newProject(db, 'Mixed');
    await db.rows(`UPDATE "projects" SET "gitApprovals" = $1::jsonb WHERE "id" = $2`, [
      JSON.stringify(MIXED_BEFORE),
      fixture.mixed,
    ]);
  },

  // Bug caught: an existing project losing or flipping one of its five switches, or coming out with
  // workflowDispatch off; a new project not starting with it on; a shape the gate cannot read (the
  // key missing, a fifth-key-only object, an extra key, a non-boolean) let in.
  afterUp: async (db) => {
    expect(await approvalsOf(db, fixture.mixed)).toEqual({
      ...MIXED_BEFORE,
      workflowDispatch: true,
    });
    await db.probe(async (q) => {
      const made = await newProject(q, 'New');
      expect(await approvalsOf(q, made)).toEqual({
        push: false,
        prCreate: false,
        issueCreate: false,
        merge: true,
        worktreeRemove: true,
        workflowDispatch: true,
      });
      const six = { ...MIXED_BEFORE, workflowDispatch: false };
      const { workflowDispatch: _omitted, ...five } = six;
      expect([
        await setApprovals(q, made, JSON.stringify(six)),
        await setApprovals(q, made, JSON.stringify(five)),
        await setApprovals(q, made, JSON.stringify({ ...six, deploy: true })),
        await setApprovals(q, made, JSON.stringify({ ...six, workflowDispatch: 'yes' })),
        await setApprovals(q, made, JSON.stringify({ ...six, workflowDispatch: null })),
        await setApprovals(q, made, '[true]'),
      ]).toEqual([
        null,
        'projects_gitApprovals_check',
        'projects_gitApprovals_check',
        'projects_gitApprovals_check',
        'projects_gitApprovals_check',
        'projects_gitApprovals_check',
      ]);
    });
  },

  // Bug caught: the down leaving the sixth key, which the five-key check (and migration 79's code)
  // refuses, or touching the five switches it keeps.
  afterDown: async (db) => {
    expect(await approvalsOf(db, fixture.mixed)).toEqual(MIXED_BEFORE);
    await db.probe(async (q) => {
      const made = await newProject(q, 'Old');
      expect(await approvalsOf(q, made)).toEqual({
        push: false,
        prCreate: false,
        issueCreate: false,
        merge: true,
        worktreeRemove: true,
      });
    });
  },
};

export default step;
