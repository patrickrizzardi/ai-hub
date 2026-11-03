import type * as v from 'valibot';
import type { OpordParagraph } from '../validation/Board';
import {
  AreasAnswerSchema,
  HardToUndoAnswerSchema,
  IntentAnswerSchema,
  KindAnswerSchema,
  ObjectiveAnswerSchema,
  RouteChoiceAnswerSchema,
  UnknownsAnswerSchema,
} from './answers';
import {
  AcceptanceAnswerSchema,
  ApproachAnswerSchema,
  CardsAnswerSchema,
  CommandAnswerSchema,
  FoundationAnswerSchema,
  MeasuresAnswerSchema,
  MissionAnswerSchema,
  OverlapAnswerSchema,
  ParkedAnswerSchema,
  SituationAnswerSchema,
  SpikesAnswerSchema,
  spikesNeeded,
  SupportAnswerSchema,
} from './rapid';
import { routeOf } from './route';

/*
 * The planning tool's questions, as data (.claude/plans/planning-tool-decisions.md, "Sequences are
 * data"). A guided session (server/modules/planning/) asks one sequence's questions in `order`, and
 * the engine (engine.ts) reads nothing else: a new style is new entries here, plus the finisher
 * that commits what its answers say. Each entry has:
 *  - key: unique across every sequence, the id plan_answer names;
 *  - writes: the OPORD paragraphs or plan fields its answer feeds ('route' for an answer the routing
 *    rule reads, route.ts);
 *  - ask and shape: what the agent is asked, and the JSON its answer takes, both shown with the
 *    question;
 *  - schema: that JSON's shape, checked first;
 *  - check: the mechanical check that runs once the shape fits (checks.ts, and the server's checks
 *    for the ones that read the owner's messages or a workspace);
 *  - dependsOn: the questions whose answers this one is built on, so revisiting one of them
 *    reopens this one too;
 *  - when: a branch condition on the answers given so far; a question whose condition is false is
 *    skipped, and is not needed to finish;
 *  - shows: what the hub works out and shows with the question (the similar open plans, the parked
 *    entries for the areas), which its answer must cover.
 * There is no table for questions yet: they change with the code that checks them.
 */

export const sequenceNames = ['routing', 'rapid'] as const;

export type SequenceName = (typeof sequenceNames)[number];

export const checkKinds = [
  // the shape is the whole check
  'shape',
  'objective',
  'intent',
  'areas',
  'hardToUndo',
  'unknowns',
  'overlap',
  'parked',
  'situation',
  'mission',
  'measures',
  'foundation',
  'spikes',
  'approach',
  'cards',
  'acceptance',
  'support',
  'command',
] as const;

export type CheckKind = (typeof checkKinds)[number];

// What an answer feeds: an OPORD paragraph, the routing rule, or a field of the plan row ('plan' the
// row itself, created by O1; 'links' its parent and superseded plans).
export type PlanWrite =
  OpordParagraph | 'route' | 'plan' | 'links' | 'measures' | 'budget' | 'cards';

export type QuestionShows = 'overlap' | 'parked';

// The answers given so far that stand (status answered), by question key.
export type Answered = Readonly<Record<string, unknown>>;

export interface Question {
  key: string;
  title: string;
  sequence: SequenceName;
  order: number;
  writes: ReadonlyArray<PlanWrite>;
  ask: string;
  shape: string;
  schema: v.GenericSchema;
  check: CheckKind;
  dependsOn: ReadonlyArray<string>;
  when?: (answered: Answered) => boolean;
  shows?: QuestionShows;
}

export const questions: ReadonlyArray<Question> = [
  {
    key: 'R1',
    title: 'Kind',
    sequence: 'routing',
    order: 1,
    writes: ['route'],
    ask: 'What kind of work is this: build something, answer a question, simulate something against reality, or run a campaign?',
    shape: '{"kind": "build" | "question" | "simulate" | "campaign"}',
    schema: KindAnswerSchema,
    check: 'shape',
    dependsOn: [],
  },
  {
    key: 'R2',
    title: 'Objective',
    sequence: 'routing',
    order: 2,
    writes: ['mission', 'route'],
    ask: 'What can someone do once this lands ("you can now ..."), and what exit test does a named person perform to show it: who, and what they do and see? Name one deliverable; several, or a problem you cannot state yet, send the work to strategic planning.',
    shape:
      '{"deliverables": [{"youCanNow": "...", "exitTest": {"who": "...", "does": "..."}}]} or {"unclear": "what about the problem is unclear"}',
    schema: ObjectiveAnswerSchema,
    check: 'objective',
    dependsOn: [],
  },
  {
    key: 'R3',
    title: 'Intent',
    sequence: 'routing',
    order: 3,
    writes: ['intent'],
    ask: "What is the owner's intent: quote the owner's own words exactly as they wrote them in a message, or propose one in your words. A proposal goes to the owner for approval and the session waits for the answer.",
    shape:
      '{"quote": "the owner\'s words, copied exactly"} or {"proposal": "the intent in your words"}',
    schema: IntentAnswerSchema,
    check: 'intent',
    dependsOn: [],
  },
  {
    key: 'R4',
    title: 'Size',
    sequence: 'routing',
    order: 4,
    writes: ['situation', 'route'],
    ask: "Which areas does the work touch (paths in the project's workspace, or systems by name), and how many agents work on it?",
    shape:
      '{"areas": [{"path": "server/modules/board"} or {"system": "the task board"}], "agents": 1}',
    schema: AreasAnswerSchema,
    check: 'areas',
    dependsOn: [],
  },
  {
    key: 'R5',
    title: 'Hard to undo',
    sequence: 'routing',
    order: 5,
    writes: ['route'],
    ask: 'What is hard to undo: anything that changes or deletes existing data (a migration that rewrites, drops or retypes stored rows or columns, a backfill that rewrites values rows already hold, deletes), money, or a published external API? A schema change that only adds is not hard to undo, and neither is filling a newly added column with its default or a computed value, which is part of the add; any validation schema change is not either.',
    shape:
      '{"none": true} or {"items": [{"what": "...", "kind": "data" | "money" | "publishedApi"}]}',
    schema: HardToUndoAnswerSchema,
    check: 'hardToUndo',
    dependsOn: [],
  },
  {
    key: 'R6',
    title: 'Unknowns',
    sequence: 'routing',
    order: 6,
    writes: ['route'],
    ask: 'Which questions can the code and docs not answer? For each, say where you already looked (docs, existing code, prior plans, spikes, the parked ledger) and what you searched for, and found nothing. An unknown with nothing searched is refused: finding an existing answer is cheaper than a spike. Answering that nothing is unknown needs the same evidence: say where you looked and what for in searched, or it is refused.',
    shape:
      '{"none": true, "searched": [{"where": "docs" | "code" | "plans" | "spikes" | "parked", "what": "..."}]} or {"items": [{"question": "...?", "searched": [{"where": "docs" | "code" | "plans" | "spikes" | "parked", "what": "..."}]}]}',
    schema: UnknownsAnswerSchema,
    check: 'unknowns',
    dependsOn: [],
  },
  {
    key: 'R7',
    title: 'Route',
    sequence: 'routing',
    order: 7,
    writes: ['route'],
    ask: 'The answers route this work to a planning style the hub has not built yet (the route is shown above). Plan it with rapid operational instead, or stop here? Either way the route it would have taken is recorded.',
    shape: '{"proceed": "rapid" | "abandon"}',
    schema: RouteChoiceAnswerSchema,
    check: 'shape',
    dependsOn: ['R1', 'R2', 'R4', 'R5', 'R6'],
    when: (answered) => {
      const routed = routeOf(answered);
      return routed !== null && !routed.built;
    },
  },
  {
    key: 'O1',
    title: 'Overlap',
    sequence: 'rapid',
    order: 1,
    writes: ['plan', 'links', 'situation'],
    ask: "The hub lists the project's open plans that look like this one (shown below). Give each one a call: none (unrelated), supersede (this plan takes over part of it; it is recorded as the plan this one supersedes, at most one), or finishFirst (this plan does not commit until that plan is done or cancelled). With nothing flagged, send an empty list. The plan row is created with this answer. When anything was flagged, your calls go to your lead on a card blocked on lead (to the owner when no seat leads you) and the session waits for the confirmation. The hub wakes your lead for the card: a running session, else its latest session in your project, else a new session it starts; the reply says which. No run is started for the owner.",
    shape:
      '{"calls": [{"planId": 12, "call": "none" | "supersede" | "finishFirst", "why": "optional"}]}',
    schema: OverlapAnswerSchema,
    check: 'overlap',
    dependsOn: [],
    shows: 'overlap',
  },
  {
    key: 'O2',
    title: 'Parked',
    sequence: 'rapid',
    order: 2,
    writes: ['situation', 'cards'],
    ask: "The hub lists the entries of the project's parked ledger (.claude/plans/parked.md) that name an area from R4 (shown below). Mark each one: fired (its trigger has fired, so it joins this plan's scope and a card must take it on in O9), waiting (its trigger has not fired), or overtaken (it no longer applies). With nothing listed, send an empty list.",
    shape:
      '{"marks": [{"entry": "the heading, exactly as listed", "mark": "fired" | "waiting" | "overtaken"}]}',
    schema: ParkedAnswerSchema,
    check: 'parked',
    dependsOn: [],
    shows: 'parked',
  },
  {
    key: 'O3',
    title: 'Situation',
    sequence: 'rapid',
    order: 3,
    writes: ['situation'],
    ask: 'What exists today that the work touches: files and folders (paths in the workspace), tables, endpoints, each with a note on what it is now.',
    shape:
      '{"items": [{"path": "server/modules/board/plans.ts" or "table": "boardPlans" or "endpoint": "PATCH /api/v1/plans/:id", "note": "what it does today"}]}',
    schema: SituationAnswerSchema,
    check: 'situation',
    dependsOn: [],
  },
  {
    key: 'O4',
    title: 'Mission',
    sequence: 'rapid',
    order: 4,
    writes: ['mission', 'intent', 'links'],
    ask: "Who does what, and why, and the end state when it is done. If this plan serves a parent plan, name it and carry its intent and its parent's intent word for word in carriedIntent, never a paraphrase.",
    shape:
      '{"who": "...", "what": "...", "why": "...", "endState": "...", "parentPlanId": 7 or null, "carriedIntent": ["the parent\'s intent, exactly", "the grandparent\'s intent, exactly"]}',
    schema: MissionAnswerSchema,
    check: 'mission',
    dependsOn: [],
  },
  {
    key: 'O5',
    title: 'Measures',
    sequence: 'rapid',
    order: 5,
    writes: ['measures'],
    ask: 'How will you know it worked: at least one measure of effectiveness (did we hit the goal) and one of performance (did we do the work).',
    shape: '{"measures": [{"kind": "effectiveness" | "performance", "text": "..."}]}',
    schema: MeasuresAnswerSchema,
    check: 'measures',
    dependsOn: [],
  },
  {
    key: 'O6',
    title: 'Foundation',
    sequence: 'rapid',
    order: 6,
    writes: ['situation'],
    ask: "What does this work build on (a schema, an API, a process boundary, a function later code calls)? Mark each seam proven (name the run that proves it: a test, a spike's findings), unproven (it becomes a spike in O7), or notApplicable (why nothing designed sits under it). Then the shared-state line: each value the work adds that two clients could see differently, its owner and how two clients are shown to agree, or none and why.",
    shape:
      '{"seams": [{"seam": "...", "proven": "the run" or "unproven": true or "notApplicable": "why"}], "sharedState": "..."}',
    schema: FoundationAnswerSchema,
    check: 'foundation',
    dependsOn: [],
  },
  {
    key: 'O7',
    title: 'Spikes',
    sequence: 'rapid',
    order: 7,
    writes: ['execution', 'cards'],
    ask: 'One spike for each R6 unknown (by its number, from 1) and each unproven O6 seam (by its name): its key, title and owner (an agent id: yourself, or an agent you lead; a spike you own yourself is created queued and unassigned, see O9), its exit questions, the answer you predict before it starts, a time box in minutes, and the fallback when the box runs out (fake it, author it, or park the question). Each spike becomes a card that the cards waiting on it depend on. Asked only when R6 lists unknowns or O6 has an unproven seam.',
    shape:
      '{"spikes": [{"key": "S1", "covers": {"unknown": 1} or {"seam": "..."}, "title": "...", "owner": 3, "exitQuestions": ["...?"], "predicted": "...", "timeBoxMinutes": 60, "fallback": "..."}]}',
    schema: SpikesAnswerSchema,
    check: 'spikes',
    dependsOn: ['O6'],
    when: spikesNeeded,
  },
  {
    key: 'O8',
    title: 'Approach',
    sequence: 'rapid',
    order: 8,
    writes: ['execution'],
    ask: 'The approach: name one, the pick, and a line on why. When R5 named anything hard to undo, weigh at least two approaches, each with its tradeoffs, and say which you pick and why.',
    shape:
      '{"approaches": [{"name": "...", "tradeoffs": "..."}], "pick": "the name of one", "why": "..."}',
    schema: ApproachAnswerSchema,
    check: 'approach',
    dependsOn: [],
  },
  {
    key: 'O9',
    title: 'Cards',
    sequence: 'rapid',
    order: 9,
    writes: ['execution', 'cards'],
    ask: "The cards: each with a key, a title, one owner (an agent id: yourself, or an agent you lead; a card owned by an agent you lead is assigned to it at the commit, while one you own yourself is created unassigned, because only a lead assigns a card and only to an agent it leads, and a queued card is started only by its assignee, so it waits there until the owner or your lead assigns it), one outcome, the files or areas it touches, the spikes it waits on, and the cards it depends on. Cards run in parallel by default: a dependency names its reason (output: it needs the other card's output; sameFiles: they touch the same files; interface: an interface the other card sets is not frozen yet) and why. Two cards touching the same files depend on each other or are split. Every spike blocks at least one card. A card that takes on a fired parked entry from O2 names it in fromParked. A card that carries out something R5 named as hard to undo names that item in hardToUndo, by its number in R5's list from 1 (refused when R5 has no such item): the card is then high-risk, so even once its checks pass it waits on the owner's approval before done; its lead can change that later.",
    shape:
      '{"cards": [{"key": "C1", "title": "...", "owner": 3, "outcome": "...", "touches": [{"path": "..."} or {"system": "..."}], "waitsOn": ["S1"], "dependsOn": [{"card": "C2", "reason": "output" | "sameFiles" | "interface", "why": "..."}], "fromParked": ["the entry heading"], "hardToUndo": 1 (optional)}]}',
    schema: CardsAnswerSchema,
    check: 'cards',
    dependsOn: ['O2', 'O7'],
  },
  {
    key: 'O10',
    title: 'Acceptance checks',
    sequence: 'rapid',
    order: 10,
    writes: ['execution', 'cards'],
    ask: 'For each card of O9, the checks that prove it done, up to 20 a card, each 1 to 4000 characters. A command check ({"command": "..."}, or a plain string) is run by the hub when the card is moved to done: with sh, against a read-only copy of the project\'s files as they are at that moment (ignored files left out but the project\'s own node_modules copied in, and no git history, so a command that runs git fails), with no network and a 10 minute limit, so name commands that pass on exit 0 from those files alone (no install, no fetch, no git, no writes into the project). A human check ({"human": "..."}) is what the owner looks at: once every command passes, the card waits on the owner\'s approval before done. The checks are stored on the card, where the worker cannot edit them (only its lead or the owner can), and the card\'s exit test is written from them; a reviewer grades their strength later.',
    shape:
      '{"checks": [{"card": "C1", "checks": [{"command": "bun run test server/test/x.test.ts"}, {"human": "the board reads well on a phone"}]}]}',
    schema: AcceptanceAnswerSchema,
    check: 'acceptance',
    dependsOn: ['O9'],
  },
  {
    key: 'O11',
    title: 'Support',
    sequence: 'rapid',
    order: 11,
    writes: ['support', 'budget'],
    ask: 'The budget (minutes, and cost in US dollars if you have one; a guess until 20 comparable runs exist), the tools the work needs, the environments it runs in (throwaway ones only: say how each is made fresh and thrown away), and what is out of scope (parked, not built).',
    shape:
      '{"budget": {"minutes": 240, "costUsd": 12}, "tools": ["..."], "environments": [{"name": "...", "createdBy": "...", "destroyedBy": "..."}], "outOfScope": ["..."]}',
    schema: SupportAnswerSchema,
    check: 'support',
    dependsOn: [],
  },
  {
    key: 'O12',
    title: 'Command and signal',
    sequence: 'rapid',
    order: 12,
    writes: ['commandSignal'],
    ask: 'When the leader is called in (triggers; leave them out for the defaults: a scope question, a deadlock between agents, finished work, the plan no longer fitting, a step or repetition limit hit, a stop-or-continue call), the stop rules, and who reviews. Stop rules are set by the leader, never the worker. Either quote each one word for word from a message your lead sent you or the owner wrote (the message that started this turn counts), or propose them in proposedStopRules: the proposal goes on a card to your leader (your lead when you have one, whom the hub wakes or starts a session for as for O1, otherwise the owner, for whom no run is started), the session waits, and you are woken with their answer; confirmed, the proposed words become the stop rules with the leader recorded as their source.',
    shape:
      '{"triggers": ["..."] (optional), "stopRules": [{"quote": "the leader\'s words, copied exactly"}] or "proposedStopRules": ["the stop rule you propose"], "reviewers": ["..."]}',
    schema: CommandAnswerSchema,
    check: 'command',
    dependsOn: [],
  },
];

const byKey = new Map(questions.map((question) => [question.key, question]));

export const questionOf = (key: string): Question | undefined => byKey.get(key);

// One sequence's questions in the order they are asked.
export const questionsIn = (sequence: SequenceName): ReadonlyArray<Question> =>
  questions.filter((question) => question.sequence === sequence).sort((a, b) => a.order - b.order);
