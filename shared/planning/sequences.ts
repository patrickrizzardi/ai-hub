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
 *    skipped, and is not needed to finish.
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
] as const;

export type CheckKind = (typeof checkKinds)[number];

export type PlanWrite = OpordParagraph | 'route';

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
    ask: 'What is hard to undo: anything that changes or deletes existing data (a migration that rewrites, drops or retypes stored rows or columns, a backfill, deletes), money, or a published external API? A schema change that only adds, and any validation schema change, is not hard to undo.',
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
    ask: 'Which questions can the code and docs not answer? For each, say where you already looked (docs, existing code, prior plans, spikes, the parked ledger) and what you searched for, and found nothing. An unknown with nothing searched is refused: finding an existing answer is cheaper than a spike.',
    shape:
      '{"none": true} or {"items": [{"question": "...?", "searched": [{"where": "docs" | "code" | "plans" | "spikes" | "parked", "what": "..."}]}]}',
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
];

const byKey = new Map(questions.map((question) => [question.key, question]));

export const questionOf = (key: string): Question | undefined => byKey.get(key);

// One sequence's questions in the order they are asked.
export const questionsIn = (sequence: SequenceName): ReadonlyArray<Question> =>
  questions.filter((question) => question.sequence === sequence).sort((a, b) => a.order - b.order);
