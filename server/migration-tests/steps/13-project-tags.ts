import type { Queries } from '../db';
import type { Step } from '../step';
import { assertHighLinkKeysCarryUser, linkFixture } from './6-agent-rules';

/*
 * Migration 13 (projectTags), over a project and a tag of each of migration 6's step's two users.
 * Migration 14's step links the same projects.
 */

export const projects = { a: 0, b: 0 };
const tags = { a: 0, b: 0 };

const newProject = async (q: Queries, userId: number): Promise<number> =>
  q.id(
    `INSERT INTO "projects" ("userId", "name", "workspacePath", "createdAt", "updatedAt")
     VALUES ($1, 'p', '/workspaces/link', now(), now())`,
    [userId],
  );

const newTag = async (q: Queries, userId: number): Promise<number> =>
  q.id(
    `INSERT INTO "tags" ("userId", "name", "createdAt", "updatedAt") VALUES ($1, $2, now(), now())`,
    [userId, `link-${crypto.randomUUID()}`],
  );

const step: Step = {
  seed: async (db) => {
    projects.a = await newProject(db, linkFixture.userA);
    projects.b = await newProject(db, linkFixture.userB);
    tags.a = await newTag(db, linkFixture.userA);
    tags.b = await newTag(db, linkFixture.userB);
  },

  afterUp: async (db) =>
    assertHighLinkKeysCarryUser(
      db,
      'projectTags',
      { column: 'projectId', a: projects.a, b: projects.b, key: 'projectTags_project_fkey' },
      { column: 'tagId', a: tags.a, b: tags.b, key: 'projectTags_tag_fkey' },
    ),
};

export default step;
