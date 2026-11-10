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
import { DOCS_MAX, DocsAnswerSchema } from './docs';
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
 *    entries for the areas, the verifier lenses on offer, the docs that mention what the cards
 *    touch), which its answer must cover or pick from, or for the docs may draw on.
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
  'docs',
] as const;

export type CheckKind = (typeof checkKinds)[number];

// What an answer feeds: an OPORD paragraph, the routing rule, or a field of the plan row ('plan' the
// row itself, created by O1; 'links' its parent and superseded plans).
export type PlanWrite =
  OpordParagraph | 'route' | 'plan' | 'links' | 'measures' | 'cards' | 'intentReading';

export type QuestionShows = 'overlap' | 'parked' | 'lenses' | 'docs';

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
    ask: 'What is hard to undo: anything that changes or deletes existing data (a migration that rewrites, drops or retypes stored rows or columns, a backfill that rewrites values rows already hold, deletes), money, or a published external API? A schema change that only adds is not hard to undo, and neither is filling a newly added column with its default or a computed value, which is part of the add; any validation schema change is not either. A list of items goes to the owner on one card naming each item, and the session waits for their answer once: approved, the plan goes on; rejected with a note, this question reopens with the note.',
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
    ask: 'Which questions can the code and docs not answer? For each, say where you already looked (docs, existing code, prior plans, spikes, the parked ledger) and what you searched for, and found nothing. An unknown with nothing searched is refused: finding an existing answer is cheaper than a spike. Answering that nothing is unknown needs the same evidence: say where you looked and what for in searched, or it is refused. If you have the recon tool, do the looking in code and docs with it: write the what of each search as what you searched for plus the citations recon returned for it (path:startLine-endLine, read at the commit it states), so the next reader can trust them and re-read only what changed.',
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
    writes: ['mission', 'intent', 'links', 'intentReading'],
    ask: "Who does what, and why, and the end state when it is done. If this plan serves a parent plan, name it and carry its intent and its parent's intent word for word in carriedIntent, never a paraphrase. Then, separately, your own reading of the owner's intent: reading (2 to 4 plain sentences) is how YOU read it, not the owner's words and not the intent said back in other words; say what you took it to mean and what you would build differently depending on the answer to what you are unsure of. unsure (0 to 3 items) are questions the owner could answer to correct your reading, each ending in ?; an empty list says nothing is unclear. The hub stores both on the plan, apart from the owner's words, so the owner can catch a misreading before cards are built on it.",
    shape:
      '{"who": "...", "what": "...", "why": "...", "endState": "...", "reading": "2 to 4 sentences: how you read the intent", "unsure": ["a question the owner could answer", ...] or [], "parentPlanId": 7 or null, "carriedIntent": ["the parent\'s intent, exactly", "the grandparent\'s intent, exactly"]}',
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
    ask: "The cards, each one deliverable that one agent finishes in one go (split a card that is bigger): each with a key, a title, one owner (an agent id: yourself, or an agent you lead; a card owned by an agent you lead is assigned to it at the commit, while one you own yourself is created unassigned, because only a lead assigns a card and only to an agent it leads, and a queued card is started only by its assignee, so it waits there until the owner or your lead assigns it), one outcome, the files or areas it touches, the spikes it waits on, and the cards it depends on. Cards run in parallel by default: a dependency names its reason (output: it needs the other card's output; sameFiles: they touch the same files; interface: an interface the other card sets is not frozen yet) and why. Two cards touching the same files depend on each other or are split. Every spike blocks at least one card. A card that takes on a fired parked entry from O2 names it in fromParked. A card that carries out something R5 named as hard to undo names that item in hardToUndo, by its number in R5's list from 1 (refused when R5 has no such item); the owner approved R5's items once, so the card needs no approval of its own. A touches path becomes a link of the card: it may end in a line range (server/a.ts:12-30), so paste the citations recon returned as they are; the worker trusts a citation unless its file changed since the card was filed.",
    shape:
      '{"cards": [{"key": "C1", "title": "...", "owner": 3, "outcome": "...", "touches": [{"path": "..."} or {"system": "..."}], "waitsOn": ["S1"], "dependsOn": [{"card": "C2", "reason": "output" | "sameFiles" | "interface", "why": "..."}], "fromParked": ["the entry heading"], "hardToUndo": 1 (optional)}]}',
    schema: CardsAnswerSchema,
    check: 'cards',
    dependsOn: ['O2', 'O7'],
  },
  {
    key: 'O10',
    title: 'Done criteria',
    sequence: 'rapid',
    order: 10,
    writes: ['execution', 'cards'],
    ask: "For each card of O9, the done criteria that prove it done, as plain text: up to 20 a card, each 1 to 4000 characters (a command to run, a test, a measure, or what someone looks at). The hub runs none of them: they become the card's exit test, which its leader and whoever fixes the card check by reading and running them; a reviewer grades their strength later.",
    shape:
      '{"checks": [{"card": "C1", "checks": ["bun run test server/test/x.test.ts passes", "the board reads well on a phone"]}]}',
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
    ask: 'The tools the work needs, the environments it runs in (throwaway ones only: say how each is made fresh and thrown away), and what is out of scope (parked, not built).',
    shape:
      '{"tools": ["..."], "environments": [{"name": "...", "createdBy": "...", "destroyedBy": "..."}], "outOfScope": ["..."]}',
    schema: SupportAnswerSchema,
    check: 'support',
    dependsOn: [],
  },
  {
    key: 'O12',
    title: 'Verifiers',
    sequence: 'rapid',
    order: 12,
    writes: ['commandSignal', 'cards'],
    ask: "For each card of O9, the verifier lenses it needs: each lens is a verifier agent the plan or the org allows, which checks the worker's claims when the card is finished, before it can reach done. Pick only from the lenses shown with this question; give a card an empty list when its leader alone should verify it (every card takes an empty list when none are shown). Pick a lens where its check would catch a real mistake on that card (security for a card touching auth or input handling, code for logic), not on every card.",
    shape: '{"verify": [{"card": "C1", "lenses": ["security"]}, {"card": "C2", "lenses": []}]}',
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
];

const byKey = new Map(questions.map((question) => [question.key, question]));

export const questionOf = (key: string): Question | undefined => byKey.get(key);

// One sequence's questions in the order they are asked.
export const questionsIn = (sequence: SequenceName): ReadonlyArray<Question> =>
  questions.filter((question) => question.sequence === sequence).sort((a, b) => a.order - b.order);
