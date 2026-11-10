import * as v from 'valibot';
import { ShortText, Text } from './answers';
import { foundIn } from './brainstorm';

/*
 * What the owner checkpoints of the rapid questions store and check (server/modules/planning/
 * checkpoints.ts asks the owner): the fields the hub keeps beside an answer the owner answered on
 * its card (O4's read-back, O7's unknowns and spikes), and O8, the approaches the planner lays out
 * for the owner to pick from.
 */

// The fields the hub stores beside a checkpoint answer (O4, O7): its card, the owner's approval,
// and the owner's notes.
const HUB_FIELDS = new Set(['taskId', 'approved', 'settled', 'ownerReplies']);

// An answer as the planner gave it, without what the hub stored beside it, for its strict shape.
export const plannerAnswer = (stored: unknown): unknown =>
  typeof stored !== 'object' || stored === null || Array.isArray(stored)
    ? stored
    : Object.fromEntries(Object.entries(stored).filter(([field]) => !HUB_FIELDS.has(field)));

// The owner's notes on a checkpoint card, kept on the answer they reopened (sessions.ts settle).
export const ownerNotesOf = (stored: unknown): Array<string> => {
  const notes = (stored as { ownerReplies?: unknown } | null | undefined)?.ownerReplies;
  return Array.isArray(notes)
    ? notes.filter((note): note is string => typeof note === 'string')
    : [];
};

// The most approaches O8 lays out.
export const APPROACHES_MAX = 5;

const approachEntries = {
  approaches: v.pipe(
    v.array(v.strictObject({ name: ShortText, tradeoffs: v.optional(Text) })),
    v.maxLength(APPROACHES_MAX),
  ),
  why: Text,
};

// O8: the approaches with their tradeoffs, the one the planner recommends and why; the owner picks.
export const ApproachAnswerSchema = v.strictObject({ ...approachEntries, recommend: ShortText });
export type ApproachAnswer = v.InferOutput<typeof ApproachAnswerSchema>;

/*
 * O8 as stored: the answer with the approach pick card (taskId), and once the owner answered, the
 * pick and who made it (owner: named in their note; approved: their approval of the
 * recommendation), with their words. An answer stored before the owner picked holds pick alone.
 */
export const StoredApproachSchema = v.object({
  ...approachEntries,
  recommend: v.optional(v.string()),
  pick: v.optional(v.string()),
  pickedBy: v.optional(v.picklist(['owner', 'approved'])),
  ownerWords: v.optional(v.string()),
  taskId: v.optional(v.number()),
});
export type StoredApproach = v.InferOutput<typeof StoredApproachSchema>;

// The approach a note names, matched as whole words in any case: the one named, or null for none or
// several.
export const approachNamed = (approach: StoredApproach, note: string): string | null => {
  const named = approach.approaches.filter((option) => foundIn(note, option.name, true));
  return named.length === 1 ? (named[0]?.name ?? null) : null;
};

// O8: at least two approaches, each named once with its tradeoffs, and the recommendation one of
// them.
export const approachProblem = (answer: ApproachAnswer): string | null => {
  const names = answer.approaches.map((approach) => approach.name);
  if (names.length < 2) {
    return 'Weigh at least two approaches, each with its tradeoffs: the owner picks between them';
  }
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice !== undefined) return `Approach "${twice}" is named twice`;
  const bare = answer.approaches.find((approach) => approach.tradeoffs === undefined);
  if (bare !== undefined) return `Approach "${bare.name}" needs its tradeoffs`;
  return names.includes(answer.recommend)
    ? null
    : `The recommendation "${answer.recommend}" is not one of the approaches named`;
};
