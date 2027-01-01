import type * as v from 'valibot';
import { OWNER_READS } from '../ownerText';
import type { OpordParagraph, PlanLevel, PlanStyle } from '../validation/Board';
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
  CardsAnswerSchema,
  CommandAnswerSchema,
  FoundationAnswerSchema,
  MeasuresAnswerSchema,
  MissionAnswerSchema,
  OverlapAnswerSchema,
  ParkedAnswerSchema,
  SituationAnswerSchema,
  SpikesAnswerSchema,
  SupportAnswerSchema,
} from './rapid';
import { BANK, PROBES, ProbeAnswerSchema, ReviewAnswerSchema } from './brainstorm';
import { DOCS_MAX, DocsAnswerSchema } from './docs';
import {
  ApprovalsAnswerSchema,
  CellsAnswerSchema,
  DecisionRuleAnswerSchema,
  LearnAnswerSchema,
  MeasurementAnswerSchema,
  RoundCardsAnswerSchema,
  RoundStopAnswerSchema,
} from './experiment';
import { routeOf } from './route';
import {
  ConstraintsAnswerSchema,
  DriversAnswerSchema,
  EvidenceAnswerSchema,
  GoalIntentAnswerSchema,
  LinesAnswerSchema,
  ObjectiveMeasuresAnswerSchema,
  PositioningAnswerSchema,
} from './strategic';
import { ApproachAnswerSchema } from './checkpoint';

/*
 * The planning tool's questions, as data. A guided session (server/modules/planning/) asks one sequence's questions in `order`, and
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
 *    entries for the areas, the verifier lenses on offer, the docs that mention what the cards
 *    touch), which its answer must cover or pick from, or for the docs may draw on;
 *  - drawsOn: the brainstorm answers shown with the question, which its answer quotes or cites
 *    where its check says so (server/modules/planning/checks.ts);
 *  - optional: a bank question, never current and never needed to finish, answered by its key at
 *    any point of the session (engine.ts).
 * There is no table for questions yet: they change with the code that checks them.
 */

export const sequenceNames = ['brainstorm', 'routing', 'rapid', 'strategic', 'experiment'] as const;

export type SequenceName = (typeof sequenceNames)[number];

// The plan each sequence writes, by its style and level; routing writes none of its own.
export const sequencePlans: Record<SequenceName, { style: PlanStyle; level: PlanLevel } | null> = {
  brainstorm: null,
  routing: null,
  rapid: { style: 'rapid', level: 'operational' },
  strategic: { style: 'strategic', level: 'strategic' },
  experiment: { style: 'experiment', level: 'operational' },
};

// The child types a strategic plan's line of effort may name: every built sequence that writes an
// operational plan, so a style counts here the day its sequence exists.
export const childTypes: ReadonlyArray<SequenceName> = sequenceNames.filter(
  (name) => sequencePlans[name]?.level === 'operational',
);

export const checkKinds = [
  // the shape is the whole check
  'shape',
  'probe',
  'review',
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
  'docs',
  'goalIntent',
  'constraints',
  'evidence',
  'drivers',
  'goalObjective',
  'positioning',
  'lines',
  'learn',
  'cells',
  'measurement',
  'decisionRule',
  'approvals',
  'roundCards',
] as const;

export type CheckKind = (typeof checkKinds)[number];

// What an answer feeds: an OPORD paragraph, the routing rule, or a field of the plan row ('plan' the
// row itself, created by O1; 'links' its parent and superseded plans).
export type PlanWrite =
  | OpordParagraph
  | 'route'
  | 'plan'
  | 'links'
  | 'measures'
  | 'cards'
  | 'intentReading'
  | 'styleFields';

export type QuestionShows =
  'overlap' | 'parked' | 'lenses' | 'docs' | 'lessons' | 'parentLine' | 'strategicParents';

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
  drawsOn?: ReadonlyArray<string>;
  optional?: boolean;
}

const PROBE_SHAPE =
  '{"quote": "the owner\'s words, copied exactly", "challenge": "your own pushback on that answer"} or {"proposal": "the answer you draft for the owner"} or {"ask": true} or {"opinion": "your own view, only when the owner asked for it"}; once the owner has answered on its card, {"challenge": "..."} alone';

const PROBE_HOW =
  "Answer in the owner's words, never yours: quote them (a message they typed, or an earlier brainstorm answer they typed on a card) with your challenge, your own pushback on their answer that the hub keeps as yours; or send the question to the owner on a card with proposal (your draft of their answer) or ask (no draft), and the session waits for them: they approve your draft or answer in their own words, or on an ask answer or ask for your opinion. When the owner asks for your view, answer with opinion: it goes to them on a card, and is kept as your opinion, never as their words, once they accept it, or replaced by their words when they override it. Once they have answered on a card this question reopens for your challenge alone.";

// The brainstorm's probes and the owner's bank (brainstorm.ts), as questions.
const brainstormQuestions: ReadonlyArray<Question> = [
  ...PROBES.map((probe, index) => ({
    key: probe.key,
    title: probe.title,
    sequence: 'brainstorm' as const,
    order: index + 1,
    writes: ['situation' as const],
    ask: `Ask the owner, one question at a time: "${probe.ask}" ${PROBE_HOW}`,
    shape: PROBE_SHAPE,
    schema: ProbeAnswerSchema,
    check: 'probe' as const,
    dependsOn: [],
  })),
  ...BANK.map((question, index) => ({
    key: question.key,
    title: question.title,
    sequence: 'brainstorm' as const,
    order: 100 + index,
    writes: ['situation' as const],
    ask: `From the owner's question bank (${question.group}), optional: "${question.ask}" ${PROBE_HOW} A challenge is welcome with a quote and not required.`,
    shape: PROBE_SHAPE,
    schema: ProbeAnswerSchema,
    check: 'probe' as const,
    dependsOn: [],
    optional: true,
  })),
];

const REVIEW_ASK =
  "Send the whole draft to the owner before anything commits: the hub writes every answer of this sequence into one card, with the brainstorm, and the session waits for the owner. Approved, the plan commits. Rejected with a note that starts with a question's key (such as O8:), that question and those built on it reopen with the note; a note with no key reopens this question with the note, for you to revisit the question it is about with plan_revisit, or to send the draft again unchanged.";

export const questions: ReadonlyArray<Question> = [
  {
    key: 'R1',
    title: 'Kind',
    sequence: 'routing',
    order: 1,
    writes: ['route'],
    ask: 'What kind of work is this: build something, answer a question, simulate something against reality, run a campaign, or reach a goal (a number by a date, such as 1000 paying users by a date, planned as a parent plan with lines of effort)?',
    shape: '{"kind": "build" | "question" | "simulate" | "campaign" | "goal"}',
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
    ask: "What is the owner's intent: quote the owner's own words exactly as they wrote them in a message or typed on a brainstorm card, or propose one in your words. A proposal goes to the owner for approval and the session waits for the answer. When the owner answered B1 or B2 in their own words (shown below), quote them: a proposal is refused.",
    shape:
      '{"quote": "the owner\'s words, copied exactly"} or {"proposal": "the intent in your words"}',
    schema: IntentAnswerSchema,
    check: 'intent',
    dependsOn: [],
    drawsOn: ['B1', 'B2'],
  },
  {
    key: 'R4',
    title: 'Size',
    sequence: 'routing',
    order: 4,
    writes: ['situation', 'route'],
    ask: "Which areas does the work touch (paths in the project's workspace, paths the work will create marked new, or systems by name), and how many agents work on it?",
    shape:
      '{"areas": [{"path": "server/modules/board"} or {"path": "server/modules/new-thing", "new": true} or {"system": "the task board"}], "agents": 1}',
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
    ask: 'What is hard to undo: anything that changes or deletes existing data (a migration that rewrites, drops or retypes stored rows or columns, a backfill that rewrites values rows already hold, deletes), money, or a published external API? A schema change that only adds is not hard to undo, and neither is filling a newly added column with its default or a computed value, which is part of the add; any validation schema change is not either. A list of items goes to the owner on one card naming each item, and the session waits for their answer once: approved, the plan goes on; rejected with a note, this question reopens with the note.',
    shape:
      '{"none": true} or {"items": [{"what": "...", "kind": "data" | "money" | "publishedApi"}]}',
    schema: HardToUndoAnswerSchema,
    check: 'hardToUndo',
    dependsOn: [],
    drawsOn: ['B5'],
  },
  {
    key: 'R6',
    title: 'Unknowns',
    sequence: 'routing',
    order: 6,
    writes: ['route'],
    ask: 'Which questions can the code and docs not answer? For each, say where you already looked (docs, existing code, prior plans, spikes, the parked board cards) and what you searched for, and found nothing. An unknown with nothing searched is refused: finding an existing answer is cheaper than a spike. Answering that nothing is unknown needs the same evidence: say where you looked and what for in searched, or it is refused. If you have the recon tool, do the looking in code and docs with it: write the what of each search as what you searched for plus the citations recon returned for it (path:startLine-endLine, read at the commit it states), so the next reader can trust them and re-read only what changed.',
    shape:
      '{"none": true, "searched": [{"where": "docs" | "code" | "plans" | "spikes" | "parked", "what": "..."}]} or {"items": [{"question": "...?", "searched": [{"where": "docs" | "code" | "plans" | "spikes" | "parked", "what": "..."}]}]}',
    schema: UnknownsAnswerSchema,
    check: 'unknowns',
    dependsOn: [],
    drawsOn: ['B6'],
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
    ask: "The hub lists the project's open plans that look like this one (shown below). Give each one a call: none (unrelated), supersede (this plan takes over part of it; it is recorded as the plan this one supersedes, at most one), or finishFirst (this plan does not commit until that plan is done or cancelled). With nothing flagged, send an empty list. The plan row is created with this answer. Your calls stand as yours: nobody confirms them, and the plan's situation paragraph records them.",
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
    ask: 'The hub lists the project\'s parked board cards (cards in status parked) that name an area from R4 (shown below), each by its card number and title. Mark each one, naming it as listed (entry: "#12 Title"): fired (its trigger has fired, so it joins this plan\'s scope and a card must take it on in O9), waiting (its trigger has not fired), or overtaken (it no longer applies). With nothing listed, send an empty list.',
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
    ask: 'What exists today that the work touches: files and folders (paths in the workspace), tables, endpoints, each with a note on what it is now. A file the work will create is a path marked new: true, with a note on what it will be; it counts as an item, so an empty repository is answered with new paths.',
    shape:
      '{"items": [{"path": "server/modules/board/plans.ts" or "path": "server/modules/board/new.ts", "new": true or "table": "boardPlans" or "endpoint": "PATCH /api/v1/plans/:id", "note": "what it does today"}]}',
    schema: SituationAnswerSchema,
    check: 'situation',
    dependsOn: [],
  },
  {
    key: 'O4',
    title: 'Mission',
    sequence: 'rapid',
    order: 4,
    writes: ['mission', 'intent', 'links', 'intentReading'],
    ask: `Who does what, and why, and the end state when it is done. Say whether this plan belongs under a strategic plan, the hub asks it of every operational plan and refuses an answer that leaves it open. The hub shows below the strategic plans you could name, each with its lines of effort. When this plan is the work of one of those lines, send that plan as parentPlanId and the line's key as lineKey (the plan then stands in that line of the parent's execution, and the line must be open for a child plan as plan_start's line check says), and carry its intent and its parent's intent word for word in carriedIntent, never a paraphrase. When it belongs under none, send noParentReason: one sentence saying why no strategic plan has this work as a line of effort; the hub stores it on the plan. Then, separately, your own reading of the owner's intent: reading (about 3 plain sentences) is how YOU read it, not the owner's words and not the intent said back in other words; say what you took it to mean and what you would build differently depending on the answer to what you are unsure of. unsure (0 to 3 items) are questions the owner could answer to correct your reading, each one sentence that names the choice, gives your recommended default when you have one, and ends in ?; an empty list says nothing is unclear. The hub stores both on the plan, apart from the owner's words, so the owner can catch a misreading before cards are built on it. The answer goes to the owner on a card (the intent read-back) and the session waits: they confirm the reading, or answer its questions and correct it in a note, which reopens O4 with their words for you to rewrite the reading against, and the read-back goes to them again. What the owner reads in reading and in each unsure question: ${OWNER_READS}.`,
    shape:
      '{"who": "...", "what": "...", "why": "...", "endState": "...", "reading": "about 3 sentences: how you read the intent", "unsure": ["one sentence naming the choice, with your default if you have one?", ...] or [], "parentPlanId": 7 and "lineKey": "L0" or neither, "noParentReason": "why it belongs under no strategic plan" when there is no parent, "carriedIntent": ["the parent\'s intent, exactly", "the grandparent\'s intent, exactly"]}',
    schema: MissionAnswerSchema,
    check: 'mission',
    dependsOn: [],
    drawsOn: ['B1', 'B2'],
    shows: 'strategicParents',
  },
  {
    key: 'O5',
    title: 'Measures',
    sequence: 'rapid',
    order: 5,
    writes: ['measures'],
    ask: "How will you know it worked: at least one measure of effectiveness (did we hit the goal) and one of performance (did we do the work). When the owner answered B3 (how they'll know) in their own words (shown below), at least one measure of effectiveness carries owner: the words of theirs it rests on, copied exactly from B3.",
    shape:
      '{"measures": [{"kind": "effectiveness" | "performance", "text": "...", "owner": ["the owner\'s B3 words this measure rests on"] (optional)}]}',
    schema: MeasuresAnswerSchema,
    check: 'measures',
    dependsOn: [],
    drawsOn: ['B3'],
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
    ask: `One spike for each R6 unknown (by its number, from 1) and each unproven O6 seam (by its name), unless you cut it: its key, title and owner (an agent id: yourself, or an agent you lead; a spike you own yourself is created queued and unassigned, see O9), its exit questions, the answer you predict before it starts (one sentence), a time box in minutes, and the fallback when the box runs out (fake it, author it, or park the question). Each spike becomes a card that the cards waiting on it depend on. Always asked: with nothing unknown and every seam proven, send an empty list. The answer goes to the owner on one card with the unknowns and seams (the unknowns and spikes check) and the session waits: approved, the spikes stand; rejected with a note adding or cutting, this question reopens with their words. A spike the owner asked for covers {"owner": "their words, copied from their note"}; an unknown or seam you leave without a spike is named in cut with why, and the owner sees every cut on the card. What the owner reads in the spikes (title, predicted answer, fallback): ${OWNER_READS}.`,
    shape:
      '{"spikes": [{"key": "S1", "covers": {"unknown": 1} or {"seam": "..."} or {"owner": "the owner\'s words asking for it"}, "title": "...", "owner": 3, "exitQuestions": ["...?"], "predicted": "...", "timeBoxMinutes": 60, "fallback": "..."}], "cut": [{"unknown": 2} or {"seam": "...", "why": "..."}] (optional)}',
    schema: SpikesAnswerSchema,
    check: 'spikes',
    dependsOn: ['O6'],
    drawsOn: ['B6'],
  },
  {
    key: 'O8',
    title: 'Approach',
    sequence: 'rapid',
    order: 8,
    writes: ['execution'],
    ask: `The approaches: at least two, each with its tradeoffs (one or two sentences), and the one you recommend with why (about two sentences, naming the tradeoff that decides it). The owner picks: the answer goes to them on a card (the approach pick) and the session waits. Approved, your recommendation is the pick; rejected with a note naming one approach as listed, that one is; a note naming none of them (or several) reopens this question with their words. What the owner reads in the tradeoffs and the why: ${OWNER_READS}.`,
    shape:
      '{"approaches": [{"name": "...", "tradeoffs": "..."}], "recommend": "the name of one", "why": "..."}',
    schema: ApproachAnswerSchema,
    check: 'approach',
    dependsOn: [],
    drawsOn: ['B5', 'B6'],
  },
  {
    key: 'O9',
    title: 'Cards',
    sequence: 'rapid',
    order: 9,
    writes: ['execution', 'cards'],
    ask: "The cards, each one deliverable that one agent finishes in one go (split a card that is bigger): each with a key, a title, one owner (an agent id: yourself, or an agent you lead; a card owned by an agent you lead is assigned to it at the commit, while one you own yourself is created unassigned, because only a lead assigns a card and only to an agent it leads, and a queued card is started only by its assignee, so it waits there until the owner or your lead assigns it), one outcome, the files or areas it touches, the spikes it waits on, and the cards it depends on. Cards run in parallel by default: a dependency names its reason (output: it needs the other card's output; sameFiles: they touch the same files; interface: an interface the other card sets is not frozen yet) and why. Two cards touching the same files depend on each other or are split. Every spike blocks at least one card. A card that takes on a fired parked entry from O2 names it in fromParked. A card that carries out something R5 named as hard to undo names that item in hardToUndo, by its number in R5's list from 1 (refused when R5 has no such item); the owner approved R5's items once, so the card needs no approval of its own. A path the work will create is marked new: true (it must not exist yet). A touches path becomes a link of the card: it may end in a line range (server/a.ts:12-30), so paste the citations recon returned as they are; the worker trusts a citation unless its file changed since the card was filed. Work that already finished before this plan commits (a dispatched worker ran while the owner's checkpoints were pending) is filed as a card for it with ranBefore: {sessionIds: [the sessions that did the work, 1 to 50], evidence: a commit sha on the project's default branch that proves it}; the hub then writes the card's history from those sessions' run records (started at the earliest run start, done at the latest run end, with the owner agent as actor), so the after-action review sees the real time. A ranBefore card is refused unless: every session is the hub user's, ran as the card's owner and is in your dispatch tree (you dispatched it, at any depth); each session has at least one run and none still open (a session still running is filed without ranBefore, as a normal card); the evidence is a commit on the default branch (as of the hub's last fetch); and it has no waitsOn and depends only on other ranBefore cards. Its O10 entry must carry claims. A ranBefore card is created already finished: it does not wait to be accepted or assigned.",
    shape:
      '{"cards": [{"key": "C1", "title": "...", "owner": 3, "outcome": "...", "touches": [{"path": "..."} or {"path": "...", "new": true} or {"system": "..."}], "waitsOn": ["S1"], "dependsOn": [{"card": "C2", "reason": "output" | "sameFiles" | "interface", "why": "..."}], "fromParked": ["the entry as O2 listed it, #12 Title"], "hardToUndo": 1 (optional), "ranBefore": {"sessionIds": ["the uuid of a finished session of the owner you dispatched"], "evidence": "a commit sha on the default branch"} (optional, only for work already finished)}]}',
    schema: CardsAnswerSchema,
    check: 'cards',
    dependsOn: ['O2', 'O7'],
    drawsOn: ['B4'],
  },
  {
    key: 'O10',
    title: 'Done criteria',
    sequence: 'rapid',
    order: 10,
    writes: ['execution', 'cards'],
    ask: "For each card of O9, the done criteria that prove it done, as plain text: up to 20 a card, each 1 to 4000 characters (a command to run, a test, a measure, or what someone looks at). The hub runs none of them: they become the card's exit test, which its leader and whoever fixes the card check by reading and running them; a reviewer grades their strength later. A card that has ranBefore in O9 also carries claims, as an agent finishing a card with an exit test does in move_task: one {criterion, evidence} for each done criterion, the evidence being where the proof lives (a test name, a file:line, a command and its output, a log path); the hub keeps them on the card, and starts the card's verifiers on them when O12 gives it lenses. Any other card takes no claims.",
    shape:
      '{"checks": [{"card": "C1", "checks": ["bun run test server/test/x.test.ts passes", "the board reads well on a phone"], "claims": [{"criterion": "bun run test server/test/x.test.ts passes", "evidence": "server/test/x.test.ts: 4 pass"}] (only on a ranBefore card, one per criterion)}]}',
    schema: AcceptanceAnswerSchema,
    check: 'acceptance',
    dependsOn: ['O9'],
  },
  {
    key: 'O11',
    title: 'Support',
    sequence: 'rapid',
    order: 11,
    writes: ['support'],
    ask: 'The tools the work needs, the environments it runs in (throwaway ones only: say how each is made fresh and thrown away), and what is out of scope (parked, not built). When the owner answered B4 (out of scope) or B5 (constraints) in their own words (shown below), copy the words of theirs this plan holds to into ownerOutOfScope and ownerConstraints, exactly as they wrote them.',
    shape:
      '{"tools": ["..."], "environments": [{"name": "...", "createdBy": "...", "destroyedBy": "..."}], "outOfScope": ["..."], "ownerOutOfScope": ["the owner\'s B4 words"] (optional), "ownerConstraints": ["the owner\'s B5 words"] (optional)}',
    schema: SupportAnswerSchema,
    check: 'support',
    dependsOn: [],
    drawsOn: ['B4', 'B5'],
  },
  {
    key: 'O12',
    title: 'Verifiers',
    sequence: 'rapid',
    order: 12,
    writes: ['commandSignal', 'cards'],
    ask: "For each card of O9, the verifier lenses it needs: each lens is a verifier agent the plan or the org allows, which checks the worker's claims when the card is finished, before it can reach done. Pick only from the lenses shown with this question; pick the lenses whose standard applies to what the card changes (security for a card touching auth or input handling, code for logic, test for logic with tests). Every card needs a decision: only a card with nothing to review (a fact-finding job, a measurement) takes an empty list, and then noneBecause says why (every card does when no lenses are shown). A card with no lens decision is refused.",
    shape:
      '{"verify": [{"card": "C1", "lenses": ["security"]}, {"card": "C2", "lenses": [], "noneBecause": "a measurement; nothing to review"}]}',
    schema: CommandAnswerSchema,
    check: 'command',
    dependsOn: ['O9'],
    shows: 'lenses',
  },
  {
    key: 'O13',
    title: 'Documentation',
    sequence: 'rapid',
    order: 13,
    writes: ['execution', 'cards'],
    ask: `Which docs does this plan make false, or leave missing? A plan that finishes leaves its docs true, so the plan ends with one docs card that edits what the plan made false or missing and nothing else: no essays, no tidying of docs the plan does not touch. Name only existing docs that describe files or behavior this plan changes (change "update": each claim the plan makes false gets fixed or deleted), and a new doc only where this plan changes a contract a user or an agent relies on, such as an API, a hub tool, a schema or a screen's behavior (change "new"). At most ${DOCS_MAX} docs, each a .md path from the repository root with a one-line why. The hub shows the docs on the project's default branch that mention a path the O9 cards touch: pick from them, or name others from your own recon. owner is the docs card's owner, as in O9 (an agent id: yourself, or an agent you lead). The card depends on every O9 card, links the docs and the paths the cards touch, and the hub writes its done criteria: every changed or added claim cites the code it describes as path:start-end at the plan's final commit, no sentence describes behavior the code no longer has, and no doc the plan did not need to change was changed. An allowed verifier carrying the docs lens checks it when one exists (shown below); otherwise its leader does. When no doc needs changing, answer none with a one-line reason (the plan changes nothing anyone documents, or it is a research plan): no card is made, and the plan's execution paragraph records the reason.`,
    shape:
      '{"owner": 3, "docs": [{"path": "docs/board.md", "change": "update" | "new", "why": "what this plan makes false or missing in it"}]} or {"none": true, "reason": "one line on why no doc changes"}',
    schema: DocsAnswerSchema,
    check: 'docs',
    dependsOn: ['O9'],
    shows: 'docs',
  },
  {
    key: 'O14',
    title: 'Owner review',
    sequence: 'rapid',
    order: 14,
    writes: ['plan'],
    ask: REVIEW_ASK,
    shape: '{"ready": true}',
    schema: ReviewAnswerSchema,
    check: 'review',
    dependsOn: ['O1', 'O2', 'O3', 'O4', 'O5', 'O6', 'O7', 'O8', 'O9', 'O10', 'O11', 'O12', 'O13'],
  },
  {
    key: 'S1',
    title: 'Intent and target',
    sequence: 'strategic',
    order: 1,
    writes: ['intent', 'mission', 'styleFields'],
    ask: "The owner's mission for this goal, quoted word for word from a message they wrote or a brainstorm answer they typed (the same check as R3), or proposed in your words, which goes to the owner for approval while the session waits (refused when the owner answered B1 or B2 in their own words: quote them); and the target: the number, what it counts, and the date it is reached by (after today).",
    shape:
      '{"quote": "the owner\'s words, copied exactly"} or {"proposal": "..."}, plus "target": {"number": 1000, "unit": "paying users", "by": "2027-03-31"}',
    schema: GoalIntentAnswerSchema,
    check: 'goalIntent',
    dependsOn: [],
    drawsOn: ['B1', 'B2'],
  },
  {
    key: 'S2',
    title: 'Constraints',
    sequence: 'strategic',
    order: 2,
    writes: ['support', 'commandSignal', 'styleFields'],
    ask: 'The limits, asked before the objective because they decide which objectives are possible. The spend cap: the most this plan and its child plans may commit, which the owner decides, never you. Quote the owner\'s words that set it (the same check as S1\'s quote; "no paid spend" counts), or propose one, which goes to the owner for approval on a card while the session waits. It is this plan\'s own: no cap is stored anywhere else, so ask the owner when they have not said. Amount 0 is no paid spend and needs nothing more (spendCap {"quote": "no paid spend", "amount": 0} when the owner said so); a cap above 0 names its currency and period. committed is what is already committed against it before this plan (0 when left out). The channels the plan may use. The approval gates, one per scope (copy, creative, claims, legal, brand, spend, data, other), each with the approver\'s role, the lead time in days and what counts as proof of approval. Who may pause spending and publishing, and how fast. Who moves money between channels: the owner (the default) or anyone within the cap (withinCap). Any other limit (region, language, blackout dates, vendor, privacy and consent, legal reviewer) goes in other, one typed entry each. When the owner answered B5 (constraints) in their own words (shown below), copy the words of theirs this plan holds to into ownerConstraints, exactly as they wrote them.',
    shape:
      '{"spendCap": {"quote": "the owner\'s words, copied exactly" or "proposal": "...", "amount": 500, "currency": "USD", "period": "once" | "week" | "month" | "quarter" | "year", "committed": 0}, "channels": ["email"], "approvalGates": [{"scope": "copy", "approver": "the owner", "leadTimeDays": 2, "proof": "an approved card"}], "pauseAuthority": {"who": "the owner", "within": "1 hour"}, "reallocation": "owner" | "withinCap", "other": [{"kind": "region" | "language" | "blackout" | "vendor" | "privacy" | "legal" | "other", "text": "..."}], "ownerConstraints": ["the owner\'s B5 words"] (optional)}',
    schema: ConstraintsAnswerSchema,
    check: 'constraints',
    dependsOn: [],
    drawsOn: ['B5'],
  },
  {
    key: 'S3',
    title: 'Evidence',
    sequence: 'strategic',
    order: 3,
    writes: ['situation', 'styleFields'],
    ask: "What the plan stands on. (a) The owner's own data with a baseline: yes, partial or no; for yes or partial, a reference to it (a path or id), the date it was taken, a confidence label (high, medium, low) and the date it expires. (b) The product's fact sheet or market foundation: a reference with its date and confidence, or none with why. (c) The lessons the hub shows below (approved or applied lessons of the after action reviews): mark each consulted or notApplicable; all notApplicable says none apply, and with none shown send an empty list.",
    shape:
      '{"ownData": {"status": "yes" | "partial" | "no", "ref": {"ref": "...", "date": "2026-11-01", "confidence": "high" | "medium" | "low", "expires": "2027-02-01"}}, "factSheet": {"ref": {"ref": "docs/product.md", "date": "2026-10-01", "confidence": "medium"}} or {"none": "why"}, "lessons": [{"lessonId": 4, "mark": "consulted" | "notApplicable"}]}',
    schema: EvidenceAnswerSchema,
    check: 'evidence',
    dependsOn: [],
    shows: 'lessons',
  },
  {
    key: 'S4',
    title: 'What drives the plan',
    sequence: 'strategic',
    order: 4,
    writes: ['situation', 'styleFields'],
    ask: 'What drives this plan: the biggest unknown (the single thing that would change the plan most, as a question), the binding constraint (acquisition, activation, retention, monetisation, capacity or other, and why), or both. It is answered before the objective, which follows from it.',
    shape:
      '{"drive": "unknown" | "constraint" | "both", "unknown": "...?", "constraint": {"area": "acquisition" | "activation" | "retention" | "monetisation" | "capacity" | "other", "why": "..."}}',
    schema: DriversAnswerSchema,
    check: 'drivers',
    dependsOn: ['S2'],
  },
  {
    key: 'S5',
    title: 'Objective and measures',
    sequence: 'strategic',
    order: 5,
    writes: ['mission', 'measures', 'commandSignal', 'styleFields'],
    ask: "The objective of this phase, from S4: learn the unknown (kind learn) or move the constraint (kind move). The guardrails: what must not get worse while it runs, each with its limit (a cost per acquisition ceiling, retention at or above baseline, a limit on support load). The measures of effectiveness, each with its baseline (a value, or setByRound1: true when the first round sets it), its target (a value, or a range from min to max), its date (after today and no later than S1's) and its data source; and the measures of performance, each with its source. When the owner answered B3 (how they'll know) in their own words (shown below), at least one measure of effectiveness carries owner: the words of theirs it rests on, copied exactly.",
    shape:
      '{"objective": {"kind": "learn" | "move", "text": "..."}, "guardrails": [{"text": "cost per acquisition", "limit": "under 20 USD"}], "effectiveness": [{"text": "...", "baseline": {"value": 40} or {"setByRound1": true}, "target": {"value": 100} or {"min": 80, "max": 120}, "by": "2027-01-31", "source": "...", "owner": ["the owner\'s B3 words"] (optional)}], "performance": [{"text": "...", "source": "..."}]}',
    schema: ObjectiveMeasuresAnswerSchema,
    check: 'goalObjective',
    dependsOn: ['S1', 'S4'],
    drawsOn: ['B3'],
  },
  {
    key: 'S6',
    title: 'Positioning and message',
    sequence: 'strategic',
    order: 6,
    writes: ['execution', 'styleFields'],
    ask: 'The positioning, as a decision and not copy: the positioning statement, and one message per segment. A message is named by its copy id (where the published words live), never written out here, and committing the plan never counts as approving copy. Each message has its proof, traced to S3 (ownData or factSheet, which S3 must name; lesson, with the lessonId of a lesson S3 marked consulted) or cited (cite: the source).',
    shape:
      '{"statement": "...", "messages": [{"segment": "...", "copyId": "copy/onboarding-v1", "proof": [{"source": "ownData" | "factSheet" | "lesson" | "cited", "lessonId": 4, "cite": "..."}]}]}',
    schema: PositioningAnswerSchema,
    check: 'positioning',
    dependsOn: ['S3'],
  },
  {
    key: 'S7',
    title: 'Lines of effort',
    sequence: 'strategic',
    order: 7,
    writes: ['execution', 'styleFields'],
    ask: `The lines of effort. They run in parallel: a line waits on others only when it names them in after, so lines are not phases. Each line has a key, its goal, its child type (the style its child plan is planned with: ${childTypes.join(' or ')}), the lines it comes after, its entry condition, its exit criteria, its stop rule (when it stops, and the question S1 to S6 it loops back to), and its owner (an agent id: yourself, or an agent you lead). Then what the plan is not doing yet, and the date the parent plan is reviewed (after today). The commit writes one record per line, not a plan: each child plan is planned just in time, once its entry condition holds and the lines it comes after are done, with plan_start naming this plan and the line.`,
    shape:
      '{"lines": [{"key": "L1", "goal": "...", "childType": "experiment" | "rapid", "after": [] or ["L0"], "entry": "...", "exit": ["..."], "stopRule": {"when": "...", "loopsTo": "S4"}, "owner": 3}], "notYet": ["..."], "reviewBy": "2027-01-15"}',
    schema: LinesAnswerSchema,
    check: 'lines',
    dependsOn: ['S5'],
    drawsOn: ['B4'],
  },
  {
    key: 'S8',
    title: 'Owner review',
    sequence: 'strategic',
    order: 8,
    writes: ['plan'],
    ask: REVIEW_ASK,
    shape: '{"ready": true}',
    schema: ReviewAnswerSchema,
    check: 'review',
    dependsOn: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'],
  },
  {
    key: 'E1',
    title: 'What this round learns',
    sequence: 'experiment',
    order: 1,
    writes: ['mission', 'styleFields'],
    ask: "What this round learns, as a question, from the parent plan's S4 (shown below with the line); why the line's entry condition holds now; and the parent's intent and its parent's, carried word for word in carriedIntent, never a paraphrase.",
    shape:
      '{"learns": "...?", "entryHolds": "...", "carriedIntent": ["the parent\'s intent, exactly", "the grandparent\'s intent, exactly"]}',
    schema: LearnAnswerSchema,
    check: 'learn',
    dependsOn: [],
    shows: 'parentLine',
  },
  {
    key: 'E2',
    title: 'Cells',
    sequence: 'experiment',
    order: 2,
    writes: ['execution', 'styleFields'],
    ask: "The cells: a few combinations of segment (one the parent's S6 names), message (by copy id, never the words) and channel (one the parent's S2 allows), each with a key; the observation window in days, fixed before it starts; and the least sample per cell (min), or directional: true when the round can only point a direction.",
    shape:
      '{"cells": [{"key": "A", "segment": "...", "copyId": "copy/onboarding-v1", "channel": "email"}], "windowDays": 14, "sample": {"min": 200} or {"directional": true}}',
    schema: CellsAnswerSchema,
    check: 'cells',
    dependsOn: ['E1'],
  },
  {
    key: 'E3',
    title: 'Measurement',
    sequence: 'experiment',
    order: 3,
    writes: ['execution', 'styleFields'],
    ask: 'How the result is read, the baseline (a value, or setByThisRound: true), and the tracking it needs, each with whether it is in place. This becomes the measurement-setup card in E6, which every cell card waits on.',
    shape:
      '{"readHow": "...", "baseline": {"value": 0.04} or {"setByThisRound": true}, "tracking": [{"what": "...", "inPlace": true}]}',
    schema: MeasurementAnswerSchema,
    check: 'measurement',
    dependsOn: ['E2'],
  },
  {
    key: 'E4',
    title: 'Decision rule',
    sequence: 'experiment',
    order: 4,
    writes: ['commandSignal', 'styleFields'],
    ask: "The decision rule, written before the test: the result that promotes, the one that iterates (a new round of cells), the one that stops; the line's round cap; and what this round costs, in the parent's cap currency. The hub counts the cost with what the parent and its other child plans have committed, and refuses it over the parent's spend cap (exactly at the cap passes). A round past the cap (the cap set by the line's latest round) goes to the owner on one card, and the session waits for the answer: approved, the round goes on; rejected with a note, this question reopens with the note. Changing the cells (E2) reopens this rule, so the rule always stands on the cells it judges.",
    shape:
      '{"promote": "...", "iterate": "...", "stop": "...", "roundCap": 3, "cost": {"amount": 200, "currency": "USD"}}',
    schema: DecisionRuleAnswerSchema,
    check: 'decisionRule',
    dependsOn: ['E2'],
  },
  {
    key: 'E5',
    title: 'Approvals',
    sequence: 'experiment',
    order: 5,
    writes: ['execution', 'cards'],
    ask: "The approvals, as schedule items: each with a key, the parent's S2 gate it answers (its scope), the cells it covers and its owner (an agent id: yourself, or an agent you lead), who gets the approval from the gate's approver. Every cell needs an approval for each copy and claims gate the parent has; each approval becomes a card its cells wait on, so the gates' lead times shape the round. With no gate to answer, send an empty list.",
    shape: '{"approvals": [{"key": "AP1", "scope": "copy", "cells": ["A", "B"], "owner": 3}]}',
    schema: ApprovalsAnswerSchema,
    check: 'approvals',
    dependsOn: ['E2'],
  },
  {
    key: 'E6',
    title: 'Cards',
    sequence: 'experiment',
    order: 6,
    writes: ['execution', 'cards'],
    ask: "The round's cards, each with a key, a role, a title, an owner (an agent id: yourself, or an agent you lead) and its done criteria: one setup card (the measurement of E3, waiting on nothing but approvals), one cell card per E2 cell (role cell, naming the cell) waiting on the setup card and on every approval covering its cell, one readout card waiting on every cell card, and one decision card waiting on the readout. The decision card's outcome is one of promote, iterate (a new round: plan_start on the same line), stop, or revise-parent (plan_revise_parent, when the test proved a parent answer wrong). A cell that would run before its measurement is set up, or before its approvals, is refused.",
    shape:
      '{"cards": [{"key": "M", "role": "setup" | "cell" | "readout" | "decision", "cell": "A" (cell cards only), "title": "...", "owner": 3, "done": ["..."], "dependsOn": [] or ["M", "AP1"]}]}',
    schema: RoundCardsAnswerSchema,
    check: 'roundCards',
    dependsOn: ['E3', 'E5'],
  },
  {
    key: 'E7',
    title: 'Stop rule',
    sequence: 'experiment',
    order: 7,
    writes: ['commandSignal', 'styleFields'],
    ask: 'When this line stops, and the parent question (S1 to S6) it loops back to when it does. E8 then sends the whole round to the owner before it commits.',
    shape: '{"when": "...", "loopsTo": "S4"}',
    schema: RoundStopAnswerSchema,
    check: 'shape',
    dependsOn: [],
  },
  {
    key: 'E8',
    title: 'Owner review',
    sequence: 'experiment',
    order: 8,
    writes: ['plan'],
    ask: REVIEW_ASK,
    shape: '{"ready": true}',
    schema: ReviewAnswerSchema,
    check: 'review',
    dependsOn: ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7'],
  },
  ...brainstormQuestions,
];

const byKey = new Map(questions.map((question) => [question.key, question]));

export const questionOf = (key: string): Question | undefined => byKey.get(key);

// One sequence's questions in the order they are asked.
export const questionsIn = (sequence: SequenceName): ReadonlyArray<Question> =>
  questions.filter((question) => question.sequence === sequence).sort((a, b) => a.order - b.order);
