import type { Step } from '../step';
import { projects } from './13-project-tags';
import { assertHighLinkKeysCarryUser, linkFixture } from './6-agent-rules';

/*
 * Migration 14 (agentProjects), over migration 6's step's agents and migration 13's step's
 * projects.
 */

const step: Step = {
  afterUp: async (db) => {
    const f = linkFixture;
    await assertHighLinkKeysCarryUser(
      db,
      'agentProjects',
      { column: 'agentId', a: f.agentA, b: f.agentB, key: 'agentProjects_agent_fkey' },
      { column: 'projectId', a: projects.a, b: projects.b, key: 'agentProjects_project_fkey' },
    );
  },
};

export default step;
