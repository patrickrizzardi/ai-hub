import * as v from 'valibot';

/*
 * A plan's after action review (AAR; server/modules/board/aar.ts). The hub compiles a plan's records
 * into a pack of labelled lines and asks its leader questions about it, to learn why some plans
 * execute better than others. A plan that had a verifier fail, an escalation, a block or a time-box
 * hit is troubled and gets the four Army questions; any other is clean and gets one. The leader's
 * answer is stored on the plan (boardPlans.aar, migration 83): every cause, and every reason a
 * clean plan went right, carries a quote copied exactly from the pack with the label of the line it
 * came from, and the hub refuses a quote the freshly compiled pack does not hold.
 */

export const aarKinds = ['clean', 'troubled'] as const;

export type AarKind = (typeof aarKinds)[number];

/*
 * The items of a stored review a lesson can answer, each named by its kind and 1-based place in
 * that kind's list of the stored answers (the stored review never changes, so a place never moves).
 * A troubled review has cause, sustain and improve items, a clean one wentRight items.
 */
export const aarItemKinds = ['cause', 'sustain', 'improve', 'wentRight'] as const;

export type AarItemKind = (typeof aarItemKinds)[number];

export const AarItemRefSchema = v.strictObject({
  kind: v.picklist(aarItemKinds),
  number: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
});

export type AarItemRef = v.InferOutput<typeof AarItemRefSchema>;

const Text = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(4000));

// The shortest quote taken as evidence: shorter ones match almost any pack.
export const AAR_QUOTE_MIN = 8;

const QuoteSchema = v.pipe(v.string(), v.minLength(AAR_QUOTE_MIN), v.maxLength(2000));

// A cause (or reason) with the line of the pack it rests on: `source` is the label in square
// brackets, `quote` text copied from that line.
const GroundedSchema = {
  quote: QuoteSchema,
  source: v.pipe(v.string(), v.trim(), v.minLength(3), v.maxLength(200)),
};

export const TroubledAnswersSchema = v.strictObject({
  supposed: Text,
  happened: Text,
  causes: v.pipe(
    v.array(v.strictObject({ cause: Text, ...GroundedSchema })),
    v.minLength(1),
    v.maxLength(10),
  ),
  sustain: v.pipe(v.array(v.strictObject({ item: Text, ...GroundedSchema })), v.maxLength(10)),
  improve: v.pipe(v.array(Text), v.maxLength(10)),
});

export const CleanAnswersSchema = v.strictObject({
  wentRight: v.pipe(
    v.array(v.strictObject({ what: Text, why: Text, ...GroundedSchema })),
    v.minLength(1),
    v.maxLength(10),
  ),
});

export type TroubledAnswers = v.InferOutput<typeof TroubledAnswersSchema>;
export type CleanAnswers = v.InferOutput<typeof CleanAnswersSchema>;

// What boardPlans.aar holds once the leader has answered.
export const StoredAarSchema = v.object({
  kind: v.picklist(aarKinds),
  submittedAt: v.string(),
  submittedByAgentId: v.number(),
  answers: v.union([TroubledAnswersSchema, CleanAnswersSchema]),
});

export type StoredAar = v.InferOutput<typeof StoredAarSchema>;
