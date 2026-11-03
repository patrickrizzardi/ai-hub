import * as v from 'valibot';
import { TriggerPathSchema } from '../validation/Board';

/*
 * The shapes of the routing answers (.claude/plans/planning-tool-decisions.md, "Routing
 * questions"): what plan_answer takes for each question, as JSON. A shape only says which fields
 * exist and how long they may be; whether an answer is concrete enough is the question's check
 * (checks.ts in this folder, and server/modules/planning/checks.ts for the ones that read the
 * database or a workspace), so a refusal names what is missing instead of failing a parse.
 */

const Text = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(4000));
const ShortText = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(300));

export const workKinds = ['build', 'question', 'simulate', 'campaign'] as const;
export type WorkKind = (typeof workKinds)[number];

// R1: what kind of work this is; it picks the style family.
export const KindAnswerSchema = v.strictObject({ kind: v.picklist(workKinds) });

export type KindAnswer = v.InferOutput<typeof KindAnswerSchema>;

const DeliverableSchema = v.strictObject({
  // what someone can do once the work lands, finishing the sentence "you can now ..."
  youCanNow: ShortText,
  // who performs the exit test, and what they do and see
  exitTest: v.strictObject({ who: ShortText, does: Text }),
});

// R2: one deliverable, or several (which routes to strategic), or what is unclear about the
// problem (which routes to strategic too). Exactly one of the two fields.
export const ObjectiveAnswerSchema = v.strictObject({
  deliverables: v.optional(v.pipe(v.array(DeliverableSchema), v.maxLength(20))),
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
  messageId?: number;
  proposal?: string;
  taskId?: number;
  approved?: boolean;
}

// R4: the areas the work touches, each a path in the project's workspace or a named system, and
// how many agents work on it.
export const AreasAnswerSchema = v.strictObject({
  areas: v.pipe(
    v.array(v.strictObject({ path: v.optional(TriggerPathSchema), system: v.optional(ShortText) })),
    v.maxLength(100),
  ),
  agents: v.pipe(v.number(), v.safeInteger(), v.minValue(1), v.maxValue(100)),
});

export type AreasAnswer = v.InferOutput<typeof AreasAnswerSchema>;

export const hardToUndoKinds = ['data', 'money', 'publishedApi'] as const;

// R5: what is hard to undo, or an explicit none. Exactly one of the two fields.
export const HardToUndoAnswerSchema = v.strictObject({
  none: v.optional(v.literal(true)),
  items: v.optional(
    v.pipe(
      v.array(v.strictObject({ what: Text, kind: v.picklist(hardToUndoKinds) })),
      v.maxLength(50),
    ),
  ),
});

export type HardToUndoAnswer = v.InferOutput<typeof HardToUndoAnswerSchema>;

export const searchPlaces = ['docs', 'code', 'plans', 'spikes', 'parked'] as const;

// R6: the questions the code and docs cannot answer, each with what was searched for it and came
// up empty, or an explicit none. Exactly one of the two fields.
export const UnknownsAnswerSchema = v.strictObject({
  none: v.optional(v.literal(true)),
  items: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          question: Text,
          searched: v.pipe(
            v.array(v.strictObject({ where: v.picklist(searchPlaces), what: Text })),
            v.maxLength(20),
          ),
        }),
      ),
      v.maxLength(30),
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
