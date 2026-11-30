import { realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { Op } from 'sequelize';
import * as v from 'valibot';
import { AreasAnswerSchema, ObjectiveAnswerSchema } from '../../../shared/planning/answers';
import type { StoredIntent } from '../../../shared/planning/answers';
import { docCandidates, DOC_FILES_READ_MAX, isDocPath } from '../../../shared/planning/docs';
import type { DocCandidate } from '../../../shared/planning/docs';
import { OVERLAP_CANDIDATES, parkedCardsFor, similarPlans } from '../../../shared/planning/ledger';
import type { Flag, ParkedCard } from '../../../shared/planning/ledger';
import { CardsAnswerSchema } from '../../../shared/planning/rapid';
import type { Answered } from '../../../shared/planning/sequences';
import type { AnswerStates } from '../../../shared/planning/engine';
import BoardPlan from '../../database/models/BoardPlan';
import Project from '../../database/models/Project';
import Session from '../../database/models/Session';
import Task from '../../database/models/Task';
import { projectTip } from '../board/execution';
import { allowedVerifiers } from '../board/verify';
import { filesAt, readBlob } from '../git/repoRead';
import { launchCwd } from '../projects/launch';
import { repoPath } from '../worktrees/paths';

/*
 * What the planning checks and the questions' shown lists read outside the answer: the caller's
 * project and its workspace, the project's open plans that look like the new one (O1), the parked
 * board cards for R4's areas (O2), a parent plan's and grandparent's intent (O4), the verifier
 * lenses on offer (O12), and the docs that mention what the O9 cards touch, read at the tip of the
 * project's default branch in the hub's repository the way recon reads it (O13). Nothing here
 * writes. Finding a quote in the owner's words is quotes.ts.
 */

export interface PlanContext {
  userId: number;
  agentId: number;
  // the caller's run, whose project the paths and plans are looked up in
  sessionId: string;
  // the answers that stand, the brainstorm's and routing's included
  answered: Answered;
  // every answer row as it stands, reopened and deferred ones included (a probe waiting for its
  // challenge, a checkpoint the owner sent back with their words)
  states?: AnswerStates;
  // the plan row the session made at O1, or null before it
  planId: number | null;
  // the strategic plan and line of effort a child session plans (plan_start), none for any other
  parentPlanId?: number | null;
  lineKey?: string | null;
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

// Whether each path is in the caller's workspace, in order, or null when there is no workspace.
export const foundPaths = async (
  ctx: Pick<PlanContext, 'userId' | 'sessionId'>,
  paths: ReadonlyArray<string>,
): Promise<Array<boolean> | null> => {
  const root = await workspaceRoot(ctx);
  return root === null ? null : Promise.all(paths.map(async (path) => existsInside(root, path)));
};

// A path an answer names, and whether the plan creates it (`new: true`).
export interface NamedPath {
  path: string;
  new?: boolean | undefined;
}

/*
 * Why the paths cannot all be accepted in the caller's workspace, or null when they can. A path
 * that is not marked new must exist; one marked new must not (the mark has to be true), however
 * many times it is named. O(n) reads of the workspace for n paths.
 */
export const pathsProblem = async (
  ctx: Pick<PlanContext, 'userId' | 'sessionId'>,
  named: ReadonlyArray<NamedPath>,
): Promise<string | null> => {
  // one entry per path and mark, so a path named twice is looked up once per mark
  const unique = [
    ...new Map(named.map((entry) => [`${entry.new === true}:${entry.path}`, entry])).values(),
  ];
  if (unique.length === 0) return null;
  const found = await foundPaths(
    ctx,
    unique.map((entry) => entry.path),
  );
  if (found === null) return NO_WORKSPACE;
  const missing = unique.filter((entry, index) => found[index] !== true && entry.new !== true);
  if (missing.length > 0) {
    return `Not in the project's workspace: ${missing.map((entry) => entry.path).join(', ')}. Paths are relative to the repository root; a path the plan will create is marked new: true`;
  }
  const there = unique.filter((entry, index) => found[index] === true && entry.new === true);
  return there.length === 0
    ? null
    : `${there.map((entry) => entry.path).join(', ')} exists already: a path that exists is not new, so leave out new: true`;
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

// The open plans (neither done nor cancelled) of the caller's project that look like the new one,
// the session's own plan left out. A run in no project has none: every plan is in a project.
export const overlapFlags = async (ctx: PlanContext): Promise<Array<Flag>> => {
  const projectId = await projectOf(ctx);
  if (projectId === null) return [];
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

/*
 * The caller's project's cards in status parked that name an area of R4, by card number, or a
 * refusal when the session is in no project. A project with no parked card gives an empty list.
 * O(n) in the project's parked cards.
 */
export const parkedFor = async (
  ctx: PlanContext,
): Promise<{ entries: Array<ParkedCard> } | { unavailable: string }> => {
  const areas = v.safeParse(AreasAnswerSchema, ctx.answered['R4']);
  if (!areas.success) return { entries: [] };
  const projectId = await projectOf(ctx);
  if (projectId === null) {
    return {
      unavailable:
        'Your session is not in a project, so its parked cards cannot be read: move to the project with change_project',
    };
  }
  const cards = await Task.findAll({
    attributes: ['id', 'title', 'notes', 'links'],
    where: { userId: ctx.userId, projectId, status: 'parked' },
    order: [['id', 'ASC']],
  });
  return {
    entries: parkedCardsFor(
      cards.map((card) => ({
        id: card.id,
        title: card.title,
        notes: card.notes,
        links: card.links,
      })),
      areas.output.areas,
    ),
  };
};

// The verifier lenses O12 offers: those of the agents the session's plan allows (its own list, else
// the org's), each with the agents carrying it, by lens.
export const lensesFor = async (
  ctx: PlanContext,
): Promise<Array<{ lens: string; agents: Array<string> }>> => {
  const byLens = new Map<string, Array<string>>();
  for (const verifier of await allowedVerifiers(ctx.userId, ctx.planId)) {
    byLens.set(verifier.lens, [...(byLens.get(verifier.lens) ?? []), verifier.name]);
  }
  return [...byLens]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([lens, agents]) => ({ lens, agents }));
};

// The allowed verifier agents that carry the docs lens, which check the docs card O13 makes.
export const DOCS_LENS = 'docs';

export const docsVerifiers = async (
  ctx: Pick<PlanContext, 'userId' | 'planId'>,
): Promise<Array<string>> =>
  (await allowedVerifiers(ctx.userId, ctx.planId))
    .filter((verifier) => verifier.lens === DOCS_LENS)
    .map((verifier) => verifier.name);

const UNREAD_DOCS =
  "The hub cannot read this project's repository at its default branch, so no docs are suggested: name them from your own recon";

// Reads blobs a few at a time, so a repository with many docs does not start a git per doc at once.
const READS_AT_ONCE = 8;

/*
 * The docs O13 suggests: the markdown docs at the tip of the project's default branch (the commit
 * recon reads and the plan's cards are stamped with) that mention a path the O9 cards touch
 * (shared/planning/docs.ts docCandidates). A repository the hub cannot read, or git failing, gives
 * no candidates and a note saying so; a list cut at a read cap gives the docs read and a note.
 */
export const docCandidatesFor = async (
  ctx: PlanContext,
): Promise<{ candidates: Array<DocCandidate>; note: string | null }> => {
  const cards = v.safeParse(CardsAnswerSchema, ctx.answered['O9']);
  const touched = cards.success
    ? cards.output.cards.flatMap((card) =>
        card.touches.flatMap((touch) => (touch.path === undefined ? [] : [touch.path])),
      )
    : [];
  const projectId = await projectOf(ctx);
  const sha = await projectTip(ctx.userId, projectId);
  if (projectId === null || sha === null) return { candidates: [], note: UNREAD_DOCS };
  try {
    const repoDir = repoPath(projectId);
    const { entries, complete } = await filesAt(repoDir, sha);
    const docs = entries.filter(
      (entry) => entry.type === 'blob' && entry.mode !== '120000' && isDocPath(entry.name),
    );
    const read = docs.slice(0, DOC_FILES_READ_MAX);
    const files: Array<{ path: string; text: string }> = [];
    for (let at = 0; at < read.length; at += READS_AT_ONCE) {
      const batch = await Promise.all(
        read.slice(at, at + READS_AT_ONCE).map(async (entry) => ({
          path: entry.name,
          text: (await readBlob(repoDir, entry.oid)).bytes.toString('utf8'),
        })),
      );
      files.push(...batch);
    }
    const { candidates, more } = docCandidates(files, touched);
    const notes = [
      ...(complete ? [] : ["the repository's file list was cut at the read cap"]),
      ...(docs.length > read.length ? [`only the first ${read.length} docs were read`] : []),
      ...(more > 0 ? [`${more} more docs mention them and are not listed`] : []),
    ];
    return {
      candidates,
      note: notes.length === 0 ? null : `Some docs may be missing: ${notes.join('; ')}`,
    };
  } catch (error) {
    console.error(`Reading the docs of project ${projectId} for planning failed`, error);
    return { candidates: [], note: UNREAD_DOCS };
  }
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
