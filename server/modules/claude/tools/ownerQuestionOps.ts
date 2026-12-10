import type { QuestionAnswer, QuestionKind } from '../../../../shared/validation/SessionQuestion';

/*
 * The op behind ask_user_question (askUserQuestion.ts; sessions/ownerQuestions.ts), part of HubOps
 * (contract.ts).
 */

// A question the caller asks the owner (shared/validation/SessionQuestion.ts).
export interface OwnerQuestionInput {
  kind: QuestionKind;
  question: string;
  options?: Array<string> | undefined;
}

// How it ended: the owner's answer, as the agent reads it (text) and as it was given (answer: the
// options picked and the words typed), or no answer because the wait ran out (expired) or the
// caller's run ended first (ended). questionId is the stored question's.
export type OwnerAskOutcome = { questionId: string } & (
  | { state: 'answered'; text: string; answer: QuestionAnswer }
  // cardId: the owner's card the hub filed for the unanswered question (ownerCards.ts); null when
  // none was filed (a planning question has its own card, or filing failed)
  | { state: 'expired' | 'ended'; waitedMs: number; cardId: number | null }
);

export interface OwnerQuestionOps {
  // asks the owner a question in the caller's own session, and answers once the owner answers, the
  // cap runs out or the run ends
  askOwner: (
    input: OwnerQuestionInput,
    signal: AbortSignal | undefined,
  ) => Promise<OwnerAskOutcome>;
}
