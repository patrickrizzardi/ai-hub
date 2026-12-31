import type { AnswerStatus } from '../planning/engine';
import type { Route } from '../planning/route';
import type { SequenceName } from '../planning/sequences';

/*
 * A guided planning session (migration 63; server/modules/planning/), as the planning tools read it.
 * A session asks one sequence's questions at a time (shared/planning/sequences.ts), the brainstorm
 * first and routing next (an experiment round opens on its own questions); every answer keeps its
 * time. No REST route or socket frame carries these yet: only the hub tools
 * (plan_start, plan_answer, plan_defer, plan_revisit, plan_status) read and write them.
 *
 * status: open (questions to answer), awaiting (a card waits on the owner's answer: PlanWait),
 * committed (the plan or card it led to is written),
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
  | {
      kind: 'strategicParents';
      plans: Array<{
        planId: number;
        title: string;
        lines: Array<{ key: string; goal: string; owner: number; childPlanIds: Array<number> }>;
      }>;
    }
  | { kind: 'unavailable'; why: string };

// A brainstorm answer a later question draws on (sequences.ts drawsOn): whose words they are
// (brainstorm.ts probeForms: the owner's quoted or typed words, their approval of the planner's
// draft, or the planner's opinion they accepted) and the planner's challenge.
export interface PlanDrawnOn {
  key: string;
  title: string;
  form: 'quote' | 'ownerNote' | 'approved' | 'opinion';
  words: string;
  challenge: string | null;
}

export interface PlanQuestionView {
  key: string;
  title: string;
  ask: string;
  shape: string;
  shown: PlanShown | null;
  drawsOn: Array<PlanDrawnOn>;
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
  awaiting: { taskId: number; on: PlanWait; key: string } | null;
  answers: Array<PlanAnswerView>;
  current: PlanQuestionView | null;
  // the questions still needed: deferred, reopened, or not reached yet, in order
  open: Array<string>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/*
 * What an answer can wait on the owner for: R3's proposed intent, R5's hard-to-undo items, S1's
 * proposed mission, S2's proposed spend cap, E4's round past its line's round cap; a brainstorm
 * probe's or bank question's card (probe, bank); and the checkpoints: O4's intent read-back, O7's
 * unknowns and spikes, O8's approach pick, and the whole draft before a commit (O14, S8, E8).
 */
export const planWaits = [
  'intent',
  'risk',
  'mission',
  'cap',
  'round',
  'probe',
  'bank',
  'readBack',
  'spikes',
  'approach',
  'draft',
] as const;

export type PlanWait = (typeof planWaits)[number];

/*
 * What the owner's answer did: stands (the answer stands as approved or as the owner picked or
 * wrote it); challenge (the owner answered a probe, which reopened for the planner's challenge);
 * opinion (the owner asked for the planner's opinion, and the question reopened for it); reopened
 * (a question reopened with the owner's note: `key` names it, which a draft review's note may point
 * at another question than the one that waited).
 */
export type PlanDecidedResult = 'stands' | 'challenge' | 'opinion' | 'reopened';

/*
 * Why a question to the owner stayed on its card after the hub tried the owner's chat first
 * (server/modules/planning/owner.ts): away (no hub page of the owner's was open, so nothing was
 * asked), refused (the owner does not talk to this session directly, or the chat refused the
 * question), card (the owner picked to answer on the card), expired (no answer came within the
 * tool wait), ended (the run ended while the owner was asked), failed (the owner answered in chat
 * and the hub could not record it on the card).
 */
export type PlanChatWhy = 'away' | 'refused' | 'card' | 'expired' | 'ended' | 'failed';

// What happened along the way of one call, beyond the answer it recorded.
export type PlanOutcome =
  // chat: why the owner was not answered in chat first; null when the call did not try the chat
  | { kind: 'awaiting'; on: PlanWait; key: string; taskId: number; chat: PlanChatWhy | null }
  | {
      kind: 'decided';
      // where the owner answered: the chat of the planner's own session, or the card
      via: 'chat' | 'card';
      on: PlanWait;
      // the question the answer waited on, and the one its result applies to
      waited: string;
      key: string;
      result: PlanDecidedResult;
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
  // unassigned: the cards made for the caller as owner, which board rules leave unassigned. The
  // plan is written approved: the owner approved the whole draft before the commit ran
  | { kind: 'committed'; planId: number; taskIds: Array<number>; unassigned: Array<number> }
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
