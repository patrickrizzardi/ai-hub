import * as v from 'valibot';

/*
 * A question an agent asks the owner in its own session (the ask_user_question hub tool,
 * server/modules/claude/tools/askUserQuestion.ts), and the owner's answer. The agent's call blocks
 * until the owner answers, its wait runs out, or its run ends; the question is stored
 * (migration 95), so a page reloaded while the agent waits still shows it, and one nobody can
 * answer any more shows as closed.
 *
 * kind     choice  pick exactly one: one of the agent's options, or Other with typed text
 *          multi   pick one or more: any of the agent's options, Other with typed text among them
 *          open    no options: the owner types the answer
 * options  the agent's options, QUESTION_OPTIONS_MIN to QUESTION_OPTIONS_MAX of them, in its order;
 *          empty for an open question. The hub always offers Other after them (OTHER_OPTION),
 *          which is never stored here and never one of the agent's.
 * state    open      the agent is waiting for the answer
 *          answered  the owner answered; `answer` holds it
 *          expired   the agent's wait ran out (the hub's tool time limit) before an answer
 *          ended     the agent's run ended first (stopped, interrupted, failed, or the hub restarted)
 *          Only an open question takes an answer.
 * answer   picked: the indexes into `options` the owner chose, ascending; text: what the owner
 *          typed, for Other in a choice or multi question and for the whole answer of an open
 *          one; null when Other was not chosen; typedInChat: true when the owner sent `text` as an
 *          ordinary chat message while the question was open (it answers the question, and goes to
 *          the agent as nothing else). Null until answered.
 *
 * Routes, under /api/v1, each the session owner's only (another user's question or session is a
 * 404, the same as one that does not exist):
 *
 * GET  /sessions/:id/questions    -> SessionQuestionList: every question of the session, oldest
 *                                    first. A client reads it on load and after every reconnect,
 *                                    and swaps in each `rowUpdated` of kind `question` between reads.
 * POST /questions/:id/answer      body QuestionAnswerBody -> SessionQuestionView, the answered
 *                                    question. 400 with a sentence to show for an answer that does
 *                                    not fit the question; 409 once the question is not open (already
 *                                    answered, or closed), with the question as it stands in
 *                                    `current` for the client to swap in. The agent gets the answer
 *                                    once, whichever tab answers first.
 *
 * The question appearing, its answer from another tab, and its close are each pushed as a
 * `rowUpdated` of kind `question` (RowUpdated.ts) carrying the fresh view.
 */

export const questionKinds = ['choice', 'multi', 'open'] as const;
export const QuestionKindSchema = v.picklist(questionKinds);
export type QuestionKind = v.InferOutput<typeof QuestionKindSchema>;

export const questionStates = ['open', 'answered', 'expired', 'ended'] as const;
export const QuestionStateSchema = v.picklist(questionStates);
export type QuestionState = v.InferOutput<typeof QuestionStateSchema>;

export const QUESTION_OPTIONS_MIN = 2;
export const QUESTION_OPTIONS_MAX = 4;
// the longest question, option and typed answer, in characters
export const QUESTION_TEXT_MAX = 2000;
export const QUESTION_OPTION_MAX = 200;
export const QUESTION_ANSWER_MAX = 4000;
export const DISCUSS_FIRST_MAX = 4000;
// the option the hub adds after the agent's; an agent may never supply one by this name
export const OTHER_OPTION = 'Other';

export const QuestionAnswerSchema = v.object({
  picked: v.array(v.pipe(v.number(), v.integer(), v.minValue(0))),
  text: v.nullable(v.string()),
  typedInChat: v.optional(v.boolean()),
});
export type QuestionAnswer = v.InferOutput<typeof QuestionAnswerSchema>;

// What POST /questions/:id/answer takes: the same shape; whether it fits the question is checked
// against the question on the server.
export const QuestionAnswerBodySchema = v.strictObject({
  picked: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(0))),
    v.maxLength(QUESTION_OPTIONS_MAX),
  ),
  text: v.nullable(v.pipe(v.string(), v.maxLength(QUESTION_ANSWER_MAX))),
});
export type QuestionAnswerBody = v.InferOutput<typeof QuestionAnswerBodySchema>;

// Times as ISO text, as they arrive in JSON.
export const SessionQuestionViewSchema = v.object({
  id: v.pipe(v.string(), v.uuid()),
  sessionId: v.pipe(v.string(), v.uuid()),
  // the asking agent's name when it asked
  agentName: v.string(),
  kind: QuestionKindSchema,
  text: v.string(),
  options: v.array(v.string()),
  state: QuestionStateSchema,
  answer: v.nullable(QuestionAnswerSchema),
  createdAt: v.string(),
  // when it stopped being open (answered, expired or ended); null while open
  closedAt: v.nullable(v.string()),
});
export type SessionQuestionView = v.InferOutput<typeof SessionQuestionViewSchema>;

export const SessionQuestionListSchema = v.object({
  questions: v.array(SessionQuestionViewSchema),
});
export type SessionQuestionList = v.InferOutput<typeof SessionQuestionListSchema>;
