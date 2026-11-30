import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import ProjectNoteBudget from '../../database/models/ProjectNoteBudget';
import {
  NoteBudgetQuerySchema,
  ProjectNoteBudgetInputSchema,
} from '../../../shared/validation/Note';
import type {
  NoteBudgetOverviewRow,
  NoteBudgetUse,
  ProjectNoteBudget as ProjectNoteBudgetView,
} from '../../../shared/validation/Note';
import { hubSettings } from '../settings/hubSettings';
import { findAudienceNotes } from './audience';
import { noteBudgetUses } from './budgetBulk';
import type { AudienceScope } from './audience';
import { attempt, fail, noSuchNote, parseInput, succeed } from './errors';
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
 * GET /api/v1/notes/budget/overview: `noteBudgetUse` for every agent of the caller in each of the
 * caller's projects and in a session with no project, so the page and the agent tools compute one
 * number. Both id lists are read with the user's id, so another user's agents and projects can
 * never appear. Seven queries however many agents and projects there are (two id lists, then
 * budgetBulk.ts noteBudgetUses); the rows are computed in memory, O(agents x projects x always-on
 * notes) time.
 */
export const findNoteBudgetOverview = async (
  userId: number,
): Promise<NoteResult<Array<NoteBudgetOverviewRow>>> => {
  const owned = await attempt(async () => ({
    agentIds: (await Agent.findAll({ attributes: ['id'], where: { userId }, order: ['id'] })).map(
      (agent) => agent.id,
    ),
    projectIds: (
      await Project.findAll({ attributes: ['id'], where: { userId }, order: ['id'] })
    ).map((project) => project.id),
  }));
  if (!owned.ok) return owned;
  const scopes: Array<AudienceScope> = owned.value.agentIds.flatMap((agentId) =>
    [null, ...owned.value.projectIds].map((projectId) => ({ userId, agentId, projectId })),
  );
  const uses = await noteBudgetUses(userId, scopes);
  if (!uses.ok) return uses;
  const rows: Array<NoteBudgetOverviewRow> = [];
  for (const [position, use] of uses.value.entries()) {
    const scope = scopes[position];
    if (scope === undefined) continue;
    rows.push({ agentId: scope.agentId, projectId: scope.projectId, ...use });
  }
  return succeed(rows);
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
