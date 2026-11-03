import * as v from 'valibot';
import {
  AreasAnswerSchema,
  ObjectiveAnswerSchema,
  RouteChoiceAnswerSchema,
} from '../../../shared/planning/answers';
import type { StoredIntent } from '../../../shared/planning/answers';
import { routeOf } from '../../../shared/planning/route';
import type { Routed } from '../../../shared/planning/route';
import { questionsIn } from '../../../shared/planning/sequences';
import type { Answered, SequenceName } from '../../../shared/planning/sequences';
import { TaskCreateSchema } from '../../../shared/validation/Board';
import type { TaskTodoView } from '../../../shared/validation/Board';
import type { PlanOutcome } from '../../../shared/validation/PlanSession';
import type PlanAnswer from '../../database/models/PlanAnswer';
import type PlanSession from '../../database/models/PlanSession';
import type { PlanSessionAttributes } from '../../database/models/PlanSession';
import Session from '../../database/models/Session';
import { insertTask } from '../board/tasks';
import { applyTodoChanges } from '../board/todos';
import type { Write } from '../board/write';

/*
 * What a guided session does when a sequence has nothing it needs left open (sessions.ts advance),
 * one finisher per sequence, inside the session's write.
 *
 * Routing reads the route (shared/planning/route.ts) and records it as routedTo, then:
 *  - card: creates one card as the agent's own (create_task's rules: unassigned, in the backlog, in
 *    the caller's project), titled with the objective, its exit test as the card's acceptance check,
 *    its notes the routing answers, and the steps work and right; the session is committed;
 *  - rapid: the session moves on to the rapid operational questions;
 *  - a route the hub has not built: R7 has asked whether to go on with rapid operational (the
 *    session moves on to those questions, routedTo keeping the route it would have taken) or stop
 *    (the session is abandoned).
 * Rapid: its questions and the commit that writes the plan and its cards come with that sequence;
 * until then a session that reaches it waits there.
 */

export interface PlanCaller {
  userId: number;
  agentId: number;
  sessionId: string;
}

export interface FinishContext {
  write: Write;
  caller: PlanCaller;
  session: PlanSession;
  rows: ReadonlyArray<PlanAnswer>;
  outcomes: Array<PlanOutcome>;
  // the steps a finisher added, published once the write has committed
  todos: Array<TaskTodoView>;
  // writes these columns on the session and bumps its version
  bump: (values: Partial<PlanSessionAttributes>) => Promise<void>;
}

// The steps a card from a plan session starts with; fast comes only with a measured need.
export const CARD_STEPS = [
  'Make it work: reach green against the exit test',
  'Make it right: clean up for simplicity and repetition, in this same task, before handing it over',
];

const TITLE_MAX = 300;

const clipped = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const answeredIn = (rows: ReadonlyArray<PlanAnswer>): Answered =>
  Object.fromEntries(
    rows.filter((row) => row.status === 'answered').map((row) => [row.questionKey, row.answer]),
  );

export const hasQuestions = (sequence: SequenceName): boolean => questionsIn(sequence).length > 0;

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
    title: clipped(`You can now ${deliverable.youCanNow}`, TITLE_MAX),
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
  const task = await insertTask(write, actor, input);
  ctx.todos.push(...(await applyTodoChanges(write, task.id, { add: CARD_STEPS })));
  await ctx.bump({ status: 'committed', taskId: task.id, routedTo: routed.route });
  ctx.outcomes.push({ kind: 'card', taskId: task.id });
};

const toRapid = async (ctx: FinishContext, routed: Routed): Promise<void> => {
  await ctx.bump({ sequence: 'rapid', routedTo: routed.route });
  ctx.outcomes.push({ kind: 'sequence', sequence: 'rapid', built: hasQuestions('rapid') });
};

const finishRouting = async (ctx: FinishContext): Promise<void> => {
  const answered = answeredIn(ctx.rows);
  const routed = routeOf(answered);
  if (routed === null) {
    throw new Error(`Plan session ${ctx.session.id} finished routing with no route`);
  }
  if (routed.route === 'card') {
    await makeCard(ctx, answered, routed);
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
  ctx.outcomes.push({ kind: 'abandoned' });
};

export const finishers: Record<SequenceName, (ctx: FinishContext) => Promise<void>> = {
  routing: finishRouting,
  // the rapid operational commit comes with its questions; a session reaching it waits there
  rapid: async () => Promise.resolve(),
};
