import type { AnswerStatus } from '../planning/engine';
import type { Route } from '../planning/route';
import type { SequenceName } from '../planning/sequences';

/*
 * A guided planning session (migration 63; server/modules/planning/), as the planning tools read it.
 * A session asks one sequence's questions at a time (shared/planning/sequences.ts), routing first;
 * every answer keeps its time. No REST route or socket frame carries these yet: only the hub tools
 * (plan_start, plan_answer, plan_defer, plan_revisit, plan_status) read and write them.
 *
 * status: open (questions to answer), awaiting (a card waits on the owner's answer: a proposed
 * intent, or the hard-to-undo items R5 named), committed (the plan or card it led to is written),
 * abandoned (stopped at the route choice, or by plan_abandon).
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
  // the verifier lenses on offer (O12): each lens with the allowed agents that carry it
  | { kind: 'lenses'; lenses: Array<{ lens: string; agents: Array<string> }> }
  // the docs that mention a path the O9 cards touch (O13), each with what it mentions; note says why
  // the list is empty or short when the repository could not be read whole; docsVerifiers are the
  // allowed agents carrying the docs lens, which check the docs card (none: its leader does)
  | {
      kind: 'docs';
      candidates: Array<{ path: string; mentions: Array<string> }>;
      note: string | null;
      docsVerifiers: Array<string>;
    }
  // the approved and applied lessons S3 marks, newest first
  | {
      kind: 'lessons';
      lessons: Array<{ id: number; class: string; appliesWhen: string; status: string }>;
    }
  // the parent plan and line an experiment plans (E1): the line as S7 wrote it, and S4's unknown
  // and constraint
  | {
      kind: 'parentLine';
      planId: number;
      title: string;
      line: { key: string; goal: string; entry: string; exit: Array<string> };
      unknown: string | null;
      constraint: string | null;
    }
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
  // the strategic plan and its line of effort this session plans a child of; null for any other
  parentPlanId: number | null;
  lineKey: string | null;
  // the card the session waits on while it is awaiting, and what it waits for: the owner's answer
  awaiting: { taskId: number; on: PlanWait } | null;
  answers: Array<PlanAnswerView>;
  current: PlanQuestionView | null;
  // the questions still needed: deferred, reopened, or not reached yet, in order
  open: Array<string>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

// What an answer can wait on the owner for: R3's proposed intent, R5's hard-to-undo items, S1's
// proposed mission, and E4's round past its line's round cap.
export type PlanWait = 'intent' | 'risk' | 'mission' | 'cap' | 'round';

// What happened along the way of one call, beyond the answer it recorded.
export type PlanOutcome =
  | { kind: 'awaiting'; on: PlanWait; taskId: number }
  | {
      kind: 'decided';
      on: PlanWait;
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
  // unassigned: the cards made for the caller as owner, which board rules leave unassigned;
  // approvalTaskId: the card the owner approves the plan on, which holds its cards until they do
  | {
      kind: 'committed';
      planId: number;
      taskIds: Array<number>;
      unassigned: Array<number>;
      approvalTaskId: number;
    }
  | { kind: 'card'; taskId: number }
  | { kind: 'sequence'; sequence: SequenceName }
  // reason: the agent's, null at the route choice; planCancelled: the plan row it cancelled, if any;
  // card: the approval card the session waited on (or took an answer on) and how it stands:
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
