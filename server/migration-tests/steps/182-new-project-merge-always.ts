import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newUser } from '../seeds';
import type { Step } from '../step';

const fixture = { owner: 0, always: 0, gated: 0, never: 0 };

const OTHERS = {
  push: true,
  prCreate: false,
  issueCreate: true,
  worktreeRemove: false,
  workflowDispatch: true,
};

const newProject = async (q: Queries, name: string, merge: string | null): Promise<number> =>
  merge === null
    ? q.id(
        `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, now(), now())`,
        [fixture.owner, name, `/workspaces/${crypto.randomUUID()}`],
      )
    : q.id(
        `INSERT INTO "projects" ("userId", "name", "workspacePath", "gitApprovals", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4::jsonb, now(), now())`,
        [
          fixture.owner,
          name,
          `/workspaces/${crypto.randomUUID()}`,
          JSON.stringify({ ...OTHERS, merge }),
        ],
      );

const approvalsOf = async (q: Queries, id: number): Promise<unknown> =>
  (await q.one(`SELECT "gitApprovals" FROM "projects" WHERE "id" = $1`, [id]))['gitApprovals'];

const madeWithDefault = async (q: Queries, merge: string): Promise<void> => {
  const made = await newProject(q, 'New', null);
  expect(await approvalsOf(q, made)).toEqual({
    push: false,
    prCreate: false,
    issueCreate: false,
    merge,
    worktreeRemove: true,
    workflowDispatch: true,
  });
};

const expectChosenSettingsKept = async (q: Queries): Promise<void> => {
  expect(await approvalsOf(q, fixture.always)).toEqual({ ...OTHERS, merge: 'always' });
  expect(await approvalsOf(q, fixture.gated)).toEqual({ ...OTHERS, merge: 'gated' });
  expect(await approvalsOf(q, fixture.never)).toEqual({ ...OTHERS, merge: 'never' });
};

const step: Step = {
  declares: {
    columns: {
      'projects.gitApprovals':
        'the column default has merge "always" (was "gated"); no row changes',
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.always = await newProject(db, 'Always', 'always');
    fixture.gated = await newProject(db, 'Gated', 'gated');
    fixture.never = await newProject(db, 'Never', 'never');
  },

  afterUp: async (db) => {
    await expectChosenSettingsKept(db);
    await db.probe(async (q) => madeWithDefault(q, 'always'));
  },

  afterDown: async (db) => {
    await expectChosenSettingsKept(db);
    await db.probe(async (q) => madeWithDefault(q, 'gated'));
  },
};

export default step;
