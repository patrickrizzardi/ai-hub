import * as v from 'valibot';
import {
  AreasAnswerSchema,
  ObjectiveAnswerSchema,
  RouteChoiceAnswerSchema,
} from '../../../shared/planning/answers';
import type { StoredIntent } from '../../../shared/planning/answers';
import { routeOf } from '../../../shared/planning/route';
import type { Routed } from '../../../shared/planning/route';
import type { Answered, SequenceName } from '../../../shared/planning/sequences';
import { DEFAULT_VERIFY_LENSES, TaskCreateSchema } from '../../../shared/validation/Board';
import type { TaskTodoView } from '../../../shared/validation/Board';
import type { PlanOutcome } from '../../../shared/validation/PlanSession';
import type BoardPlan from '../../database/models/BoardPlan';
import type PlanAnswer from '../../database/models/PlanAnswer';
import type PlanSession from '../../database/models/PlanSession';
import type { PlanSessionAttributes } from '../../database/models/PlanSession';
import Session from '../../database/models/Session';
import { projectTip } from '../board/execution';
import { insertTask } from '../board/tasks';
import { applyTodoChanges } from '../board/todos';
import type { Write } from '../board/write';
import { finishExperiment } from './experimentCommit';
import type { ChatAsk } from './owner';
import { finishRapid, runProject } from './rapid';
import { finishStrategic } from './strategicCommit';
import { clipped } from '../clipText';
import { CARD_STEPS } from './steps';

/*
 * What a guided session does when a sequence has nothing it needs left open (sessions.ts advance),
 * one finisher per sequence, inside the session's write.
 *
 * Brainstorm: the six probes stand, each in the owner's words (or the planner's opinion the owner
 * accepted) with the planner's challenge, so the session moves on to routing. The bank questions
 * are optional and stay answerable after.
 *
 * Routing reads the route (shared/planning/route.ts) and records it as routedTo, then:
 *  - card: creates one card as the agent's own (create_task's rules: unassigned, in the backlog, in
 *    the caller's project), titled with the objective, its exit test as the card's acceptance check,
 *    its notes the routing answers, and the steps work and right; the session is committed;
 *  - rapid: the session moves on to the rapid operational questions;
 *  - goal: the session moves on to the strategic questions (strategicCommit.ts writes the parent
 *    plan);
 *  - a session opened on a strategic plan's rapid line (plan_start naming the parent and the line):
 *    the parent picked the style, so it moves on to the rapid questions whatever the route, unless
 *    R7 was asked and answered abandon;
 *  - a route the hub has not built: R7 has asked whether to go on with rapid operational (the
 *    session moves on to those questions, routedTo keeping the route it would have taken) or stop
 *    (the session is abandoned).
 * The routes that go on to rapid or strategic questions write a plan, and every plan belongs to the
 * run's project, so routing is refused (PlanningError, nothing saved) when the run is in no project;
 * the card route needs none.
 * Rapid: the commit (rapid.ts finishRapid) writes the plan row and creates its cards. Strategic:
 * strategicCommit.ts writes the parent plan with its lines of effort and no cards. Experiment:
 * experimentCommit.ts writes the child plan of a line and its round's cards.
 */

export interface PlanCaller {
  userId: number;
  agentId: number;
  sessionId: string;
  // how a question to the owner is asked in the caller's own chat before it waits on its card
  // (owner.ts); left out, the question goes to the card alone
  chat?: ChatAsk | undefined;
}

// One write on a locked session, as sessions.ts hands it to the code that records an answer.
export interface SessionWrite {
  write: Write;
  caller: PlanCaller;
  session: PlanSession;
  rows: ReadonlyArray<PlanAnswer>;
  outcomes: Array<PlanOutcome>;
  // work that needs the write's commit first (starting a session), run in order once it has
  afterWrite: Array<() => Promise<void>>;
  // the cards whose question was put to the owner's chat once the write committed (owner.ts), each
  // with whether the owner answered there; sessions.ts reads the session again for them
  heard: Array<{ taskId: number; inChat: boolean }>;
  // the steps a finisher added, and the plans it wrote, published once the write has committed
  todos: Array<TaskTodoView>;
  plans: Array<BoardPlan>;
  // writes these columns on the session and bumps its version
  bump: (values: Partial<PlanSessionAttributes>) => Promise<void>;
}

export interface FinishContext extends SessionWrite {
  // reopens the answer to `key`, and the answers built on it, with why; for a finisher that finds
  // an answer it cannot finish with
  reopen: (key: string, why: string) => Promise<void>;
}

export const answeredIn = (rows: ReadonlyArray<PlanAnswer>): Answered =>
  Object.fromEntries(
    rows.filter((row) => row.status === 'answered').map((row) => [row.questionKey, row.answer]),
  );

const intentText = (intent: StoredIntent | undefined): string => {
  if (intent?.quote !== undefined) return `**Intent** (the owner's words): ${intent.quote}`;
  if (intent?.proposal !== undefined) {
    return `**Intent** (approved by the owner): ${intent.proposal}`;
  }
  return '**Intent**: none recorded';
};

const makeCard = async (ctx: FinishContext, answered: Answered, routed: Routed): Promise<void> => {
  const { write, caller, session } = ctx;
  const [deliverable] = v.parse(ObjectiveAnswerSchema, answered['R2']).deliverables ?? [];
  if (deliverable === undefined) throw new Error('A card route needs one deliverable');
  const { areas, agents } = v.parse(AreasAnswerSchema, answered['R4']);
  const run = await Session.findOne({
    attributes: ['projectId'],
    where: { id: caller.sessionId, userId: caller.userId },
    transaction: write.transaction,
  });
  const exitTest = `${deliverable.exitTest.who}: ${deliverable.exitTest.does}`;
  const input = v.parse(TaskCreateSchema, {
    title: clipped(`You can now ${deliverable.youCanNow}`),
    notes: [
      `From planning session ${session.id}. Routing found one area, one agent, no unknowns and nothing hard to undo, so this is one card with no plan.`,
      '',
      `**You can now** ${deliverable.youCanNow}`,
      `**Exit test**: ${exitTest}`,
      intentText(answered['R3'] as StoredIntent | undefined),
      `**Areas**: ${areas.map((area) => area.path ?? area.system ?? '').join(', ')}, worked by ${agents === 1 ? 'one agent' : `${agents} agents`}`,
    ].join('\n'),
    exitTest,
    projectId: run?.projectId ?? null,
  });
  const actor = { kind: 'agent', agentId: caller.agentId, sessionId: caller.sessionId } as const;
  const task = await insertTask(write, actor, input, {
    baseCommit: await projectTip(caller.userId, input.projectId ?? null),
    verifyLenses: DEFAULT_VERIFY_LENSES,
  });
  ctx.todos.push(...(await applyTodoChanges(write, task.id, { add: CARD_STEPS })));
  await ctx.bump({ status: 'committed', taskId: task.id, routedTo: routed.route });
  ctx.outcomes.push({ kind: 'card', taskId: task.id });
};

const toSequence = async (
  ctx: FinishContext,
  routed: Routed,
  sequence: 'rapid' | 'strategic',
): Promise<void> => {
  // both sequences write a plan, which belongs to the run's project: refused here, before any of
  // their questions, when the run is in none
  await runProject(ctx);
  await ctx.bump({ sequence, routedTo: routed.route });
  ctx.outcomes.push({ kind: 'sequence', sequence });
};

const toRapid = async (ctx: FinishContext, routed: Routed): Promise<void> =>
  toSequence(ctx, routed, 'rapid');

const finishRouting = async (ctx: FinishContext): Promise<void> => {
  const answered = answeredIn(ctx.rows);
  const routed = routeOf(answered);
  if (routed === null) {
    throw new Error(`Plan session ${ctx.session.id} finished routing with no route`);
  }
  const chosen = v.safeParse(RouteChoiceAnswerSchema, answered['R7']);
  if (ctx.session.lineKey !== null && !(chosen.success && chosen.output.proceed === 'abandon')) {
    await toRapid(ctx, routed);
    return;
  }
  if (routed.route === 'card') {
    await makeCard(ctx, answered, routed);
    return;
  }
  if (routed.route === 'goal') {
    await toSequence(ctx, routed, 'strategic');
    return;
  }
  if (routed.built) {
    await toRapid(ctx, routed);
    return;
  }
  if (v.parse(RouteChoiceAnswerSchema, answered['R7']).proceed === 'rapid') {
    await toRapid(ctx, routed);
    return;
  }
  await ctx.bump({ status: 'abandoned', routedTo: routed.route });
  ctx.outcomes.push({ kind: 'abandoned', reason: null, planCancelled: null, card: null });
};

const finishBrainstorm = async (ctx: FinishContext): Promise<void> => {
  await ctx.bump({ sequence: 'routing' });
  ctx.outcomes.push({ kind: 'sequence', sequence: 'routing' });
};

export const finishers: Record<SequenceName, (ctx: FinishContext) => Promise<void>> = {
  brainstorm: finishBrainstorm,
  routing: finishRouting,
  rapid: finishRapid,
  strategic: finishStrategic,
  experiment: finishExperiment,
};
