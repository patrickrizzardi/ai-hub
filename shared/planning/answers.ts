import * as v from 'valibot';
import { TriggerPathSchema } from '../validation/Board';

/*
 * The shapes of the routing answers: what plan_answer takes for each question, as JSON. A shape only says which fields
 * exist and how long they may be; whether an answer is concrete enough is the question's check
 * (checks.ts in this folder, and server/modules/planning/checks.ts for the ones that read the
 * database or a workspace), so a refusal names what is missing instead of failing a parse.
 */

// The longest a free-text field of an answer may be, and a short one (a title, a name).
export const TEXT_MAX = 4000;
export const SHORT_TEXT_MAX = 300;

export const Text = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(TEXT_MAX));
export const ShortText = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'Required'),
  v.maxLength(SHORT_TEXT_MAX),
);

// youCanNow (R2) and a seam's name (O6, O7) read as a sentence, not a title, so they have their own
// limit; SHORT_TEXT_MAX stays the limit of titles and names.
export const SENTENCE_TEXT_MAX = 500;
export const SentenceText = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1, 'Required'),
  v.maxLength(SENTENCE_TEXT_MAX),
);

// The list caps of the routing answers, named so the tool descriptions say the same numbers.
export const DELIVERABLES_MAX = 20;
export const AREAS_MAX = 100;
export const AGENTS_MAX = 100;
export const HARD_TO_UNDO_MAX = 50;
export const UNKNOWNS_MAX = 30;
export const SEARCHED_MAX = 20;

export const workKinds = ['build', 'question', 'simulate', 'campaign', 'goal'] as const;
export type WorkKind = (typeof workKinds)[number];

// R1: what kind of work this is; it picks the style family. A goal (a number to reach by a date) is
// planned strategically, with lines of effort (route.ts).
export const KindAnswerSchema = v.strictObject({ kind: v.picklist(workKinds) });

export type KindAnswer = v.InferOutput<typeof KindAnswerSchema>;

const LEADING_YOU_CAN_NOW = /^(?:you\s+can\s+now\b[\s,:;-]*)+/i;

const YouCanNowText = v.pipe(
  SentenceText,
  v.transform((sentence) => sentence.replace(LEADING_YOU_CAN_NOW, '').trim()),
  v.minLength(1, 'Name what someone can do, after "you can now"'),
);

const DeliverableSchema = v.strictObject({
  // what someone can do once the work lands, finishing the sentence "you can now ..."
  youCanNow: YouCanNowText,
  // who performs the exit test, and what they do and see
  exitTest: v.strictObject({ who: ShortText, does: Text }),
});

// R2: one deliverable, or several (which routes to strategic), or what is unclear about the
// problem (which routes to strategic too). Exactly one of the two fields.
export const ObjectiveAnswerSchema = v.strictObject({
  deliverables: v.optional(v.pipe(v.array(DeliverableSchema), v.maxLength(DELIVERABLES_MAX))),
  unclear: v.optional(Text),
});

export type ObjectiveAnswer = v.InferOutput<typeof ObjectiveAnswerSchema>;

// R3: the owner's words quoted, or a proposal for the owner to approve. Exactly one. The hub adds
// messageId once it finds the quote, taskId once it files the proposal, and approved once the owner
// approves it; an agent sending any of them is refused by the strict shape.
export const IntentAnswerSchema = v.strictObject({
  quote: v.optional(Text),
  proposal: v.optional(Text),
});

export type IntentAnswer = v.InferOutput<typeof IntentAnswerSchema>;

// R3 as stored, with what the hub found or filed.
export interface StoredIntent {
  quote?: string;
  // the stored message the quote was found in; or, for a message the hub has handed the running turn
  // and the CLI has not stored yet, the uuid the hub stamped on it (the plan row's link to the
  // stored message is filled once the turn has ended: planning/lookups.ts linkIntentMessages)
  messageId?: number;
  messageUuid?: string;
  // the brainstorm answer the quote was found in, when the owner typed it on that answer's card
  fromKey?: string;
  proposal?: string;
  taskId?: number;
  approved?: boolean;
}

// A path the plan will create: `new: true` beside the path, checked to be missing from the project's
// workspace (server/modules/planning/reads.ts pathsProblem). Without it a path must exist already.
export const NewPathSchema = v.optional(v.boolean());

// R4: the areas the work touches, each a path in the project's workspace (or one the plan will
// create, marked new) or a named system, and how many agents work on it.
export const AreasAnswerSchema = v.strictObject({
  areas: v.pipe(
    v.array(
      v.strictObject({
        path: v.optional(TriggerPathSchema),
        new: NewPathSchema,
        system: v.optional(ShortText),
      }),
    ),
    v.maxLength(AREAS_MAX),
  ),
  agents: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(AGENTS_MAX)),
});

export type AreasAnswer = v.InferOutput<typeof AreasAnswerSchema>;

export const hardToUndoKinds = ['data', 'money', 'publishedApi'] as const;

const hardToUndoEntries = {
  none: v.optional(v.literal(true)),
  items: v.optional(
    v.pipe(
      v.array(v.strictObject({ what: Text, kind: v.picklist(hardToUndoKinds) })),
      v.maxLength(HARD_TO_UNDO_MAX),
    ),
  ),
};

// R5: what is hard to undo, or an explicit none. Exactly one of the two fields. A list of items
// waits once for the owner's approval; the hub adds taskId when it files the approval card and
// approved once the owner approves, so an agent sending either is refused by the strict shape.
export const HardToUndoAnswerSchema = v.strictObject(hardToUndoEntries);

export type HardToUndoAnswer = v.InferOutput<typeof HardToUndoAnswerSchema>;

// R5 as stored, with the approval card the hub filed and the owner's approval.
export const StoredHardToUndoSchema = v.strictObject({
  ...hardToUndoEntries,
  taskId: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  approved: v.optional(v.literal(true)),
});

export type StoredHardToUndo = v.InferOutput<typeof StoredHardToUndoSchema>;

export const searchPlaces = ['docs', 'code', 'plans', 'spikes', 'parked'] as const;

const SearchedSchema = v.pipe(
  v.array(v.strictObject({ where: v.picklist(searchPlaces), what: Text })),
  v.maxLength(SEARCHED_MAX),
);

// R6: the questions the code and docs cannot answer, each with what was searched for it and came
// up empty, or an explicit none that names what was read to conclude nothing is unknown. Exactly
// one of `none` and `items`; `searched` goes with `none`.
export const UnknownsAnswerSchema = v.strictObject({
  none: v.optional(v.literal(true)),
  searched: v.optional(SearchedSchema),
  items: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          question: Text,
          searched: SearchedSchema,
        }),
      ),
      v.maxLength(UNKNOWNS_MAX),
    ),
  ),
});

export type UnknownsAnswer = v.InferOutput<typeof UnknownsAnswerSchema>;

// R7: asked only when routing points at a style the hub has not built: plan it with rapid
// operational instead, or stop here.
export const RouteChoiceAnswerSchema = v.strictObject({
  proceed: v.picklist(['rapid', 'abandon']),
});

export type RouteChoiceAnswer = v.InferOutput<typeof RouteChoiceAnswerSchema>;
