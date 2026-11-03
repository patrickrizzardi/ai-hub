import type { AnswerStatus } from '../planning/engine';
import type { Route } from '../planning/route';
import type { SequenceName } from '../planning/sequences';

/*
 * A guided planning session (migration 63; server/modules/planning/), as the planning tools read it.
 * A session asks one sequence's questions at a time (shared/planning/sequences.ts), routing first;
 * every answer keeps its time. No REST route or socket frame carries these yet: only the hub tools
 * (plan_start, plan_answer, plan_defer, plan_revisit, plan_status) read and write them.
 *
 * status: open (questions to answer), awaiting (a proposed intent waits on the owner's answer to
 * its card), committed (the plan or card it led to is written), abandoned (stopped at the route
 * choice).
 */

export const planSessionStatuses = ['open', 'awaiting', 'committed', 'abandoned'] as const;

export type PlanSessionStatus = (typeof planSessionStatuses)[number];

export interface PlanAnswerView {
  questionKey: string;
  status: AnswerStatus;
  answer: unknown;
  // why a reopened answer was reopened
  note: string | null;
  answeredAt: string;
  revisedAt: string | null;
}

export interface PlanQuestionView {
  key: string;
  title: string;
  ask: string;
  shape: string;
}

export interface PlanSessionView {
  id: number;
  agentId: number | null;
  sessionId: string | null;
  planId: number | null;
  // the card the session made when routing ended at "just a card"
  taskId: number | null;
  sequence: SequenceName;
  status: PlanSessionStatus;
  // the route the routing answers took, recorded when routing finished; the route the answers so
  // far point to is `route`
  routedTo: Route | null;
  route: Route | null;
  // the card a proposed intent waits on while the session is awaiting
  awaitingTaskId: number | null;
  answers: Array<PlanAnswerView>;
  current: PlanQuestionView | null;
  // the questions still needed: deferred, reopened, or not reached yet, in order
  open: Array<string>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

// What happened along the way of one call, beyond the answer it recorded.
export type PlanOutcome =
  | { kind: 'awaiting'; taskId: number }
  | { kind: 'decided'; approved: boolean; note: string | null }
  | { kind: 'card'; taskId: number }
  | { kind: 'sequence'; sequence: SequenceName; built: boolean }
  | { kind: 'abandoned' };

export interface PlanStep {
  session: PlanSessionView;
  // why the call changed nothing; the session is as it stands
  refused: string | null;
  outcomes: Array<PlanOutcome>;
}
