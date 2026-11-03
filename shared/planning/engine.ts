import { questionOf, questionsIn } from './sequences';
import type { Answered, Question, SequenceName } from './sequences';

/*
 * The guided session's state machine, over its answers alone: which question is current, which are
 * still open, and what answering, deferring and revisiting may do. Pure, so the server module
 * (server/modules/planning/) owns the rows and the time stamps and asks this what the next state
 * is, and the rules are tested without a database.
 *
 * An answer row is answered (it stands), deferred (skipped for now, still needed), or reopened (it
 * stood, and a revisit sent it back). The current question is the first question of the session's
 * sequence, in order, whose branch condition holds and that has no row or a reopened one. A
 * deferred question is not current again by itself: it waits until it is answered by its key. A
 * sequence is finished when none of its questions whose condition holds is open (no row, deferred
 * or reopened); only then may it commit.
 */

export const answerStatuses = ['answered', 'deferred', 'reopened'] as const;

export type AnswerStatus = (typeof answerStatuses)[number];

export interface AnswerState {
  status: AnswerStatus;
  // the last answer given; null while a question has been deferred without one
  answer: unknown;
}

export type AnswerStates = Readonly<Record<string, AnswerState>>;

export const answeredOf = (states: AnswerStates): Answered =>
  Object.fromEntries(
    Object.entries(states)
      .filter(([, state]) => state.status === 'answered')
      .map(([key, state]) => [key, state.answer]),
  );

const applies = (question: Question, answered: Answered): boolean =>
  question.when?.(answered) ?? true;

// The questions of the sequence that are needed (their condition holds) and do not stand yet.
export const openQuestions = (
  sequence: SequenceName,
  states: AnswerStates,
): ReadonlyArray<Question> => {
  const answered = answeredOf(states);
  return questionsIn(sequence).filter(
    (question) => applies(question, answered) && states[question.key]?.status !== 'answered',
  );
};

export const currentQuestion = (sequence: SequenceName, states: AnswerStates): Question | null =>
  openQuestions(sequence, states).find((question) => states[question.key]?.status !== 'deferred') ??
  null;

export const isFinished = (sequence: SequenceName, states: AnswerStates): boolean =>
  openQuestions(sequence, states).length === 0;

export interface Refusal {
  refused: string;
}

const named = (sequence: SequenceName, key: string): Question | Refusal => {
  const question = questionOf(key);
  if (question === undefined) return { refused: `There is no question ${key}` };
  if (question.sequence !== sequence) {
    return {
      refused: `${key} belongs to the ${question.sequence} questions, and this session is on the ${sequence} questions; a settled sequence is not reopened, so start a new plan session to change it`,
    };
  }
  return question;
};

const currentText = (current: Question | null): string =>
  current === null ? 'no question is current' : `the current question is ${current.key}`;

// The question an answer may be given to: the current one, or one that was deferred.
export const answerable = (
  sequence: SequenceName,
  states: AnswerStates,
  key: string,
): Question | Refusal => {
  const question = named(sequence, key);
  if ('refused' in question) return question;
  const current = currentQuestion(sequence, states);
  if (current?.key === key) return question;
  if (openQuestions(sequence, states).some((open) => open.key === key)) {
    // open but not current: deferred, so it may be answered by its key
    if (states[key]?.status === 'deferred') return question;
  }
  if (states[key]?.status === 'answered') {
    return {
      refused: `${key} is answered already; plan_revisit reopens it, and ${currentText(current)}`,
    };
  }
  return { refused: `${key} is not asked yet: ${currentText(current)}` };
};

// The question a defer may skip: only the current one.
export const deferrable = (
  sequence: SequenceName,
  states: AnswerStates,
  key: string,
): Question | Refusal => {
  const question = named(sequence, key);
  if ('refused' in question) return question;
  const current = currentQuestion(sequence, states);
  if (current?.key === key) return question;
  return { refused: `Only the current question can be deferred, and ${currentText(current)}` };
};

/*
 * The keys a revisit of `key` reopens: the question itself, which must stand or have been deferred,
 * and every question that depends on it, directly or through others, that stands or was deferred.
 * The walk goes through every dependent whatever its state, so a question that stands on a reopened
 * or unanswered one (A, then B reopened, then C answered by key after a defer) reopens too; a
 * question with no row, or one already reopened, is left as it is.
 */
export const reopenedBy = (
  sequence: SequenceName,
  states: AnswerStates,
  key: string,
): Array<string> | Refusal => {
  const question = named(sequence, key);
  if ('refused' in question) return question;
  const status = states[key]?.status;
  if (status !== 'answered' && status !== 'deferred') {
    return {
      refused:
        status === 'reopened'
          ? `${key} is reopened already: answer it with plan_answer`
          : `${key} has not been answered or deferred yet, so there is nothing to revisit`,
    };
  }
  const reached = [key];
  // the loop reaches the keys it appends, so dependents of dependents are walked too
  for (const from of reached) {
    for (const candidate of questionsIn(sequence)) {
      if (candidate.dependsOn.includes(from) && !reached.includes(candidate.key)) {
        reached.push(candidate.key);
      }
    }
  }
  return reached.filter((reachedKey) => {
    const reachedStatus = states[reachedKey]?.status;
    return reachedStatus === 'answered' || reachedStatus === 'deferred';
  });
};
