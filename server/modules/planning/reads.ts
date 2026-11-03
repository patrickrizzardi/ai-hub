import { readFile, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { Op, QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { AreasAnswerSchema, ObjectiveAnswerSchema } from '../../../shared/planning/answers';
import type { StoredIntent } from '../../../shared/planning/answers';
import { entriesFor, ledgerEntries, similarPlans } from '../../../shared/planning/ledger';
import type { Flag, LedgerEntry } from '../../../shared/planning/ledger';
import type { Answered } from '../../../shared/planning/sequences';
import { sequelize } from '../../database/models';
import BoardPlan from '../../database/models/BoardPlan';
import Project from '../../database/models/Project';
import Session from '../../database/models/Session';
import { delegatorReach } from '../org/reach';
import { launchCwd } from '../projects/launch';

/*
 * What the planning checks and the questions' shown lists read outside the answer: the caller's
 * project and its workspace, the project's open plans that look like the new one (O1), the parked
 * ledger entries for R4's areas (O2), a parent plan's and grandparent's intent (O4), and the
 * agents that lead the caller (O1's confirmation, O12's stop rules). Nothing here writes.
 */

export interface PlanContext {
  userId: number;
  agentId: number;
  // the caller's run, whose project the paths and plans are looked up in
  sessionId: string;
  // the answers that stand, routing's included
  answered: Answered;
  // the plan row the session made at O1, or null before it
  planId: number | null;
}

// The project of the caller's run, or null when it has none.
export const projectOf = async (
  ctx: Pick<PlanContext, 'userId' | 'sessionId'>,
): Promise<number | null> =>
  (
    await Session.findOne({
      attributes: ['projectId'],
      where: { id: ctx.sessionId, userId: ctx.userId },
    })
  )?.projectId ?? null;

// The real path of the caller's project's workspace, or null when it has no project, the workspace
// is not ready, or its folder is gone.
export const workspaceRoot = async (
  ctx: Pick<PlanContext, 'userId' | 'sessionId'>,
): Promise<string | null> => {
  const projectId = await projectOf(ctx);
  if (projectId === null) return null;
  const project = await Project.findOne({ where: { id: projectId, userId: ctx.userId } });
  const workspace = project === null ? null : await launchCwd(project);
  return workspace === null ? null : realpath(workspace).catch(() => null);
};

export const NO_WORKSPACE =
  'Your session is not in a project whose workspace is ready, so no path can be checked: move to the project with change_project, or name the areas as systems';

// Whether the path resolves to something inside the workspace (a symlink out of it counts as
// missing).
const existsInside = async (root: string, path: string): Promise<boolean> => {
  try {
    const real = await realpath(join(root, path));
    return real === root || real.startsWith(`${root}${sep}`);
  } catch {
    return false;
  }
};

// Why the paths cannot all be found in the caller's workspace, or null when they can.
export const pathsProblem = async (
  ctx: Pick<PlanContext, 'userId' | 'sessionId'>,
  paths: ReadonlyArray<string>,
): Promise<string | null> => {
  if (paths.length === 0) return null;
  const root = await workspaceRoot(ctx);
  if (root === null) return NO_WORKSPACE;
  const found = await Promise.all(paths.map(async (path) => existsInside(root, path)));
  const missing = paths.filter((_, index) => found[index] !== true);
  return missing.length === 0
    ? null
    : `Not in the project's workspace: ${missing.join(', ')}. Paths are relative to the repository root`;
};

// The new plan's title, from R2's deliverable.
export const planTitleOf = (answered: Answered): string => {
  const objective = v.safeParse(ObjectiveAnswerSchema, answered['R2']);
  const youCanNow = objective.success ? objective.output.deliverables?.[0]?.youCanNow : undefined;
  return `You can now ${youCanNow ?? 'do what the plan says'}`;
};

// The words the overlap check compares: the objective, its exit test, the intent and the areas.
const planWordsOf = (answered: Answered): string => {
  const objective = v.safeParse(ObjectiveAnswerSchema, answered['R2']);
  const deliverable = objective.success ? objective.output.deliverables?.[0] : undefined;
  const intent = answered['R3'] as StoredIntent | undefined;
  const areas = v.safeParse(AreasAnswerSchema, answered['R4']);
  return [
    deliverable?.youCanNow,
    deliverable?.exitTest.does,
    intent?.quote ?? intent?.proposal,
    ...(areas.success ? areas.output.areas.map((area) => area.path ?? area.system) : []),
  ]
    .filter((part) => part !== undefined)
    .join('\n');
};

// The most open plans an overlap check reads, newest first.
const OVERLAP_CANDIDATES = 500;

// The open plans (neither done nor cancelled) of the caller's project that look like the new one,
// the session's own plan left out.
export const overlapFlags = async (ctx: PlanContext): Promise<Array<Flag>> => {
  const projectId = await projectOf(ctx);
  const plans = await BoardPlan.findAll({
    attributes: ['id', 'title', 'body'],
    where: {
      userId: ctx.userId,
      projectId,
      status: { [Op.notIn]: ['done', 'cancelled'] },
      ...(ctx.planId === null ? {} : { id: { [Op.ne]: ctx.planId } }),
    },
    order: [['id', 'DESC']],
    limit: OVERLAP_CANDIDATES,
  });
  return similarPlans(planWordsOf(ctx.answered), plans);
};

export const LEDGER_PATH = '.claude/plans/parked.md';

// The parked ledger entries that name an area of R4: an empty list when the workspace has no
// ledger, or a refusal when there is no workspace to read it from.
export const parkedFor = async (
  ctx: PlanContext,
): Promise<{ entries: Array<LedgerEntry> } | { unavailable: string }> => {
  const areas = v.safeParse(AreasAnswerSchema, ctx.answered['R4']);
  if (!areas.success) return { entries: [] };
  const root = await workspaceRoot(ctx);
  if (root === null) {
    return {
      unavailable:
        'Your session is not in a project whose workspace is ready, so its parked ledger cannot be read: move to the project with change_project',
    };
  }
  const text = await readFile(join(root, LEDGER_PATH), 'utf8').catch(() => '');
  return { entries: entriesFor(ledgerEntries(text), areas.output.areas) };
};

// The intents a child of `parentPlanId` carries: the parent's and the grandparent's intent
// paragraphs, each that has one; null when the parent is not one of the user's plans.
export const ancestorIntents = async (
  userId: number,
  parentPlanId: number,
): Promise<Array<{ planId: number; intent: string }> | null> => {
  const parent = await BoardPlan.findOne({ where: { id: parentPlanId, userId } });
  if (parent === null) return null;
  const grandparent =
    parent.parentPlanId === null
      ? null
      : await BoardPlan.findOne({ where: { id: parent.parentPlanId, userId } });
  return [parent, grandparent].flatMap((plan) => {
    const intent = plan?.paragraphs?.intent?.trim() ?? '';
    return plan === null || intent === '' ? [] : [{ planId: plan.id, intent }];
  });
};

// The agents whose seats delegate to the caller's: its leads.
export const leadsOf = async (userId: number, agentId: number): Promise<Array<number>> =>
  (await delegatorReach(userId, agentId)).targets.map((target) => target.agentId);

// The id of the newest message in the caller's run, sent into it by a session of one of its leads,
// that holds the quote (`matches`), or null.
export const findLeadQuote = async (
  ctx: Pick<PlanContext, 'userId' | 'agentId' | 'sessionId'>,
  matches: (payload: Record<string, unknown>) => boolean,
): Promise<number | null> => {
  const leads = await leadsOf(ctx.userId, ctx.agentId);
  if (leads.length === 0) return null;
  const rows = await sequelize.query<{ id: number; payload: Record<string, unknown> }>(
    `SELECT m."id", m."payload" FROM "sessionMessages" m
       JOIN "sessions" s ON s."id" = m."fromSessionId"
      WHERE m."sessionId" = :sessionId AND m."type" = 'user' AND m."subpath" = ''
        AND s."userId" = :userId AND s."agentId" IN (:leads)
      ORDER BY m."id" DESC
      LIMIT 500`,
    {
      replacements: { sessionId: ctx.sessionId, userId: ctx.userId, leads },
      type: QueryTypes.SELECT,
    },
  );
  return rows.find((row) => matches(row.payload))?.id ?? null;
};
