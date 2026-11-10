import type { SessionQuestionView } from '../../../shared/validation/SessionQuestion';

/*
 * A refusal of the owner's answer to an agent's question (ownerQuestions.ts) whose message is safe
 * to show the owner. `kind` maps to an HTTP status (transport/errors.ts): 'invalid' an answer that
 * does not fit the question; 'notFound' a question that is not the caller's or does not exist;
 * 'conflict' a question no longer open, with the question as it stands in `current`.
 */

export type QuestionErrorKind = 'invalid' | 'notFound' | 'conflict';

export class QuestionError extends Error {
  readonly kind: QuestionErrorKind;
  readonly current: SessionQuestionView | undefined;

  constructor(message: string, kind: QuestionErrorKind, current?: SessionQuestionView) {
    super(message);
    this.kind = kind;
    this.current = current;
  }
}
