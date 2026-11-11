import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import ProjectNoteBudget from '../../database/models/ProjectNoteBudget';
import {
  NoteBudgetQuerySchema,
  ProjectNoteBudgetInputSchema,
} from '../../../shared/validation/Note';
import type {
  NoteBudgetUse,
  ProjectNoteBudget as ProjectNoteBudgetView,
} from '../../../shared/validation/Note';
import { hubSettings } from '../settings/hubSettings';
import { findAudienceNotes } from './audience';
import type { AudienceScope } from './audience';
import { attempt, fail, noSuchNote, parseInput } from './errors';
import type { NoteResult } from './errors';

/*
 * The always-on note budget (shared/validation/Note.ts NoteBudgetUse): how many tokens of always-on
 * note headers one agent's session may load in one project, and how many it loads. The budget is
 * the project's own (a projectNoteBudgets row, migration 97) when the project has one, which
 * replaces the hub-wide budget for that project only, else the hub-wide per-agent budget
 * (settings/hubSettings.ts noteBudgetTokens). The use is the sum of the header tokens of every
 * ALWAYS note in the session's audience (audience.ts): the agent's own, role-shared and
 * every-agent notes, global plus the project's. A note whose header is not measured yet adds
 * nothing and is counted in `unmeasuredNotes`, so the use is never reported as complete when it is
 * not.
 */

const budgetOf = async (
  scope: AudienceScope,
): Promise<{ budgetTokens: number; budgetSource: 'project' | 'hub' }> => {
  if (scope.projectId !== null) {
    const own = await ProjectNoteBudget.findOne({
      where: { projectId: scope.projectId, userId: scope.userId },
    });
    if (own !== null) return { budgetTokens: own.tokens, budgetSource: 'project' };
  }
  return { budgetTokens: (await hubSettings()).noteBudgetTokens, budgetSource: 'hub' };
};

// O(n) time and O(n) memory in the audience's always-on notes.
export const noteBudgetUse = async (
  scope: AudienceScope,
  now?: Date,
): Promise<NoteResult<NoteBudgetUse>> => {
  const audience = await findAudienceNotes(scope, {
    trigger: 'ALWAYS',
    ...(now === undefined ? {} : { now }),
  });
  if (!audience.ok) return audience;
  return attempt(async () => ({
    ...(await budgetOf(scope)),
    usedTokens: audience.value.reduce((sum, note) => sum + (note.headerTokens ?? 0), 0),
    unmeasuredNotes: audience.value.filter((note) => note.headerTokens === null).length,
    alwaysOnNotes: audience.value.length,
  }));
};

/*
 * GET /api/v1/notes/budget: the budget use of one of the caller's agents in one of the caller's
 * projects (or in a session with no project). An agent or project that is not the caller's is a
 * 'notFound'.
 */
export const findNoteBudgetUse = async (
  userId: number,
  query: unknown,
): Promise<NoteResult<NoteBudgetUse>> => {
  const parsed = parseInput(NoteBudgetQuerySchema, query);
  if (!parsed.ok) return parsed;
  const { agentId, projectId } = parsed.value;
  const owned = await attempt(async () => ({
    agents: await Agent.count({ where: { id: agentId, userId } }),
    projects: projectId === null ? 1 : await Project.count({ where: { id: projectId, userId } }),
  }));
  if (!owned.ok) return owned;
  if (owned.value.agents === 0 || owned.value.projects === 0) return fail(noSuchNote());
  return noteBudgetUse({ userId, agentId, projectId });
};

/*
 * PUT /api/v1/notes/budget/projects/:projectId: sets the project's own budget, or removes it with
 * null so the hub-wide one applies again. Removing one that is not set is not an error. A project
 * that is not the caller's is a 'notFound'.
 */
export const setProjectNoteBudget = async (
  userId: number,
  projectId: number,
  input: unknown,
): Promise<NoteResult<ProjectNoteBudgetView>> => {
  const parsed = parseInput(ProjectNoteBudgetInputSchema, input);
  if (!parsed.ok) return parsed;
  const { tokens } = parsed.value;
  return attempt(async () => {
    const found = await Project.count({ where: { id: projectId, userId } });
    if (found === 0) throw noSuchNote();
    if (tokens === null) {
      await ProjectNoteBudget.destroy({ where: { projectId, userId } });
    } else {
      await ProjectNoteBudget.upsert({ projectId, userId, tokens });
    }
    return { projectId, tokens };
  });
};
