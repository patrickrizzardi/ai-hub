import * as v from 'valibot';

export const reactionTargetKinds = ['message', 'image', 'file'] as const;
export const ReactionTargetKindSchema = v.picklist(reactionTargetKinds);
export type ReactionTargetKind = v.InferOutput<typeof ReactionTargetKindSchema>;

export const reactionStates = ['queued', 'delivered', 'failed'] as const;
export const ReactionStateSchema = v.picklist(reactionStates);
export type ReactionState = v.InferOutput<typeof ReactionStateSchema>;

export const reactionErrorCodes = ['sessionRetired', 'notReactable'] as const;
export type ReactionErrorCode = (typeof reactionErrorCodes)[number];

export const REACTION_RETIRED_MESSAGE = "This session is retired. A reaction can't reach it.";

export const EMOJI_MAX_LENGTH = 20;
export const QUOTE_MAX_CHARACTERS = 200;

const EMOJI_START =
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)/u;

export const isSingleEmoji = (text: string): boolean => {
  if (text.length === 0 || text.length > EMOJI_MAX_LENGTH) return false;
  const graphemes = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)];
  return graphemes.length === 1 && EMOJI_START.test(text);
};

const EmojiSchema = v.pipe(
  v.string(),
  v.check(isSingleEmoji, 'The reaction must be exactly one emoji'),
);

export const ReactionAddBodySchema = v.strictObject({
  targetKind: ReactionTargetKindSchema,
  targetId: v.pipe(v.string(), v.uuid()),
  emoji: EmojiSchema,
});
export type ReactionAddBody = v.InferOutput<typeof ReactionAddBodySchema>;

export const ReactionViewSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  sessionId: v.pipe(v.string(), v.uuid()),
  targetKind: ReactionTargetKindSchema,
  targetId: v.pipe(v.string(), v.uuid()),
  emoji: v.string(),
  quote: v.string(),
  state: ReactionStateSchema,
  failure: v.nullable(v.string()),
  messageId: v.nullable(v.pipe(v.string(), v.uuid())),
  removalMessageId: v.nullable(v.pipe(v.string(), v.uuid())),
  createdAt: v.string(),
  deliveredAt: v.nullable(v.string()),
  removedAt: v.nullable(v.string()),
});
export type ReactionView = v.InferOutput<typeof ReactionViewSchema>;

export const ReactionListSchema = v.object({ reactions: v.array(ReactionViewSchema) });
export type ReactionList = v.InferOutput<typeof ReactionListSchema>;
