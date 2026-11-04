import type { AnswerStatus } from '../planning/engine';
import type { Route } from '../planning/route';
import type { SequenceName } from '../planning/sequences';

/*
 * A guided planning session (migration 63; server/modules/planning/), as the planning tools read it.
 * A session asks one sequence's questions at a time (shared/planning/sequences.ts), routing first;
 * every answer keeps its time. No REST route or socket frame carries these yet: only the hub tools
 * (plan_start, plan_answer, plan_defer, plan_revisit, plan_status) read and write them.
 *
 * status: open (questions to answer), awaiting (a card waits on an answer: a proposed intent on the
 * owner's, overlap calls on the lead's confirmation, proposed stop rules on the leader's), committed (the plan or card it led to is
 * written), abandoned (stopped at the route choice).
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

// What the hub shows with a question (sequences.ts `shows`), which the answer must cover.
export type PlanShown =
  | { kind: 'overlap'; flags: Array<{ planId: number; title: string; shared: Array<string> }> }
  | { kind: 'parked'; entries: Array<string> }
  | { kind: 'unavailable'; why: string };

export interface PlanQuestionView {
  key: string;
  title: string;
  ask: string;
  shape: string;
  shown: PlanShown | null;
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
  // the card the session waits on while it is awaiting, what it waits for, on whom, and which wake
  // the hub made for a lead as the card was filed (null: the owner is the one asked)
  awaiting: {
    taskId: number;
    on: PlanWait;
    by: 'lead' | 'patrick';
    wake: LeadWake | null;
  } | null;
  answers: Array<PlanAnswerView>;
  current: PlanQuestionView | null;
  // the questions still needed: deferred, reopened, or not reached yet, in order
  open: Array<string>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

// What happened along the way of one call, beyond the answer it recorded.
export type PlanWait = 'intent' | 'overlap' | 'command';

// How the hub woke a lead for the card it filed: a session of a lead was running (or dispatched the
// planner), an idle session of the lead in the project was resumed, a new session was started for
// the lead, or none of these happened (the card waits for the lead's next run).
export type LeadWake = 'running' | 'resumed' | 'started' | 'none';

export type PlanOutcome =
  | {
      kind: 'awaiting';
      on: PlanWait;
      taskId: number;
      by: 'lead' | 'patrick';
      // null when the owner is asked
      wake: LeadWake | null;
    }
  | {
      kind: 'decided';
      on: PlanWait;
      by: 'lead' | 'patrick';
      approved: boolean;
      note: string | null;
      // the card the answer came on, and how the hub closed it (null: left where it was put)
      taskId: number;
      closedAs: 'done' | 'cancelled' | null;
    }
  | { kind: 'planCreated'; planId: number }
  // the rapid commit waits on plans O1 called finishFirst that are still open
  | { kind: 'held'; planIds: Array<number> }
  // the rapid commit found an answer that no longer fits the others, and reopened it
  | { kind: 'commitRefused'; key: string; why: string }
  // unassigned: the cards made for the caller as owner, which board rules leave unassigned
  | { kind: 'committed'; planId: number; taskIds: Array<number>; unassigned: Array<number> }
  | { kind: 'card'; taskId: number }
  | { kind: 'sequence'; sequence: SequenceName }
  // reason: the agent's, null at the route choice; planCancelled: the plan row it cancelled, if any;
  // card: the confirmation card the session waited on (or took an answer on) and how it stands:
  // done or cancelled by the hub, open (an answer that decided nothing left it where it was put, on
  // a plan that was kept), or gone (deleted); null when it waited on none
  | {
      kind: 'abandoned';
      reason: string | null;
      planCancelled: number | null;
      card: { taskId: number; status: 'done' | 'cancelled' | 'open' | 'gone' } | null;
    };

export interface PlanStep {
  session: PlanSessionView;
  // why the call changed nothing; the session is as it stands
  refused: string | null;
  outcomes: Array<PlanOutcome>;
}
