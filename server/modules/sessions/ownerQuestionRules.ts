import {
  OTHER_OPTION,
  QUESTION_ANSWER_MAX,
  QUESTION_OPTION_MAX,
  QUESTION_OPTIONS_MAX,
  QUESTION_OPTIONS_MIN,
  QUESTION_TEXT_MAX,
} from '../../../shared/validation/SessionQuestion';
import type {
  QuestionAnswer,
  QuestionAnswerBody,
  QuestionKind,
} from '../../../shared/validation/SessionQuestion';

/*
 * The rules of a question an agent asks the owner (ask_user_question, shared/validation/
 * SessionQuestion.ts), with no database: what the agent may ask, what answer fits a question, and
 * the text the agent reads back. Each check answers a refusal written for its reader (the agent for
 * a question, the owner for an answer) instead of throwing, so the caller decides how it is shown.
 */

export interface QuestionInput {
  kind: QuestionKind;
  question: string;
  options?: ReadonlyArray<string> | undefined;
}

export interface CheckedQuestion {
  kind: QuestionKind;
  text: string;
  options: Array<string>;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

const refuse = <T>(reason: string): Checked<T> => ({ ok: false, reason });

// The agent's options as asked, trimmed: each one line, unique ignoring case, and never Other.
const checkOptions = (kind: QuestionKind, given: ReadonlyArray<string>): Checked<Array<string>> => {
  const options = given.map((option) => option.trim());
  if (options.length < QUESTION_OPTIONS_MIN || options.length > QUESTION_OPTIONS_MAX) {
    return refuse(
      `a ${kind} question takes ${QUESTION_OPTIONS_MIN} to ${QUESTION_OPTIONS_MAX} options; you gave ${options.length}. The hub adds Other after them itself.`,
    );
  }
  const seen = new Set<string>();
  for (const [position, option] of options.entries()) {
    const which = `option ${position + 1}`;
    if (option === '') return refuse(`${which} is empty; every option needs words.`);
    if (option.length > QUESTION_OPTION_MAX) {
      return refuse(
        `${which} is ${option.length} characters; an option is at most ${QUESTION_OPTION_MAX}. Put the detail in the question.`,
      );
    }
    if (/[\r\n]/.test(option)) return refuse(`${which} has a line break; an option is one line.`);
    if (option.toLowerCase() === OTHER_OPTION.toLowerCase()) {
      return refuse(
        `${which} is "${option}". Do not offer Other yourself: the hub always adds it as the last option, with a box for the owner's own words.`,
      );
    }
    const key = option.toLowerCase();
    if (seen.has(key)) return refuse(`${which} repeats an earlier option ("${option}").`);
    seen.add(key);
  }
  return { ok: true, value: options };
};

// The question an agent asked, ready to store, or why it is refused (worded for the agent).
export const checkQuestion = (input: QuestionInput): Checked<CheckedQuestion> => {
  const text = input.question.trim();
  if (text === '') return refuse('the question is empty.');
  if (text.length > QUESTION_TEXT_MAX) {
    return refuse(
      `the question is ${text.length} characters; it is at most ${QUESTION_TEXT_MAX}. Say what you need decided in fewer words.`,
    );
  }
  const given = input.options ?? [];
  if (input.kind === 'open') {
    return given.length === 0
      ? { ok: true, value: { kind: 'open', text, options: [] } }
      : refuse('an open question takes no options; leave options out, or ask a choice question.');
  }
  const options = checkOptions(input.kind, given);
  return options.ok
    ? { ok: true, value: { kind: input.kind, text, options: options.value } }
    : options;
};

// The owner's answer as stored, or why it does not fit the question (worded for the owner).
export const checkAnswer = (
  question: { kind: QuestionKind; options: ReadonlyArray<string> },
  body: QuestionAnswerBody,
): Checked<QuestionAnswer> => {
  const text = body.text === null ? null : body.text.trim();
  if (text === '') {
    return refuse(
      question.kind === 'open' ? 'Type your answer to submit.' : 'Type your answer for Other.',
    );
  }
  if (text !== null && text.length > QUESTION_ANSWER_MAX) {
    return refuse(`Your answer is at most ${QUESTION_ANSWER_MAX} characters.`);
  }
  const picked = [...new Set(body.picked)].toSorted((a, b) => a - b);
  if (picked.length !== body.picked.length) return refuse('An option was picked twice.');
  if (picked.some((index) => index >= question.options.length)) {
    return refuse('That option is not one of this question’s.');
  }
  const chosen = picked.length + (text === null ? 0 : 1);
  if (question.kind === 'open') {
    return picked.length === 0 && text !== null
      ? { ok: true, value: { picked: [], text } }
      : refuse('Type your answer to submit.');
  }
  if (question.kind === 'choice' && chosen !== 1) {
    return refuse(chosen === 0 ? 'Pick an option.' : 'Pick only one option.');
  }
  if (chosen === 0) return refuse('Pick one or more.');
  return { ok: true, value: { picked, text } };
};

/*
 * The answer as the asking agent reads it, the tool's whole text. The agent's own options are one
 * line each (checkQuestion), so each picked one is one line; the owner's typed words, which may run
 * over several lines, always come last, after a line that says they follow, so nothing the owner
 * types can be read as another option.
 */
export const answerText = (
  question: { kind: QuestionKind; options: ReadonlyArray<string> },
  answer: QuestionAnswer,
): string => {
  if (question.kind === 'open') return `The owner answered:\n${answer.text ?? ''}`;
  const count = question.options.length;
  const lines = answer.picked.map(
    (index) => `- option ${index + 1} of ${count}: ${question.options[index] ?? ''}`,
  );
  const other = answer.text === null ? [] : ['- Other: the owner wrote their own answer, below'];
  const head =
    question.kind === 'choice'
      ? 'The owner picked one answer:'
      : `The owner picked ${lines.length + other.length} ${lines.length + other.length === 1 ? 'answer' : 'answers'}:`;
  const words = answer.text === null ? [] : ['The owner’s words for Other:', answer.text];
  return [head, ...lines, ...other, ...words].join('\n');
};

const CARD_TITLE_MAX = 200;

const firstLineOf = (markdown: string): string =>
  markdown
    .split('\n')
    .map((line) => line.replace(/^[\s#>*-]+/, '').trim())
    .find((line) => line !== '') ?? '';

/*
 * The owner's card for a question nobody answered in the chat (ownerCards.ts): a title from the
 * question's first line, the question and its numbered options as the card's notes, and a blocked
 * reason that says how the card is answered. The card takes only Approve or Reject with a note, so
 * the answer is the note, and the agent's message about the card says so.
 */
export const questionCard = (
  question: { kind: QuestionKind; text: string; options: ReadonlyArray<string> },
  agentName: string,
): { title: string; notes: string; reason: string } => {
  const first = firstLineOf(question.text);
  const head = `Question from ${agentName}: ${first}`;
  const title = head.length > CARD_TITLE_MAX ? `${head.slice(0, CARD_TITLE_MAX - 1)}…` : head;
  const options = question.options.map((option, index) => `${index + 1}. ${option}`);
  const notes = [
    question.text,
    ...(options.length === 0 ? [] : ['**Options**', options.join('\n')]),
  ].join('\n\n');
  return {
    title,
    notes,
    reason:
      'You did not answer this question in the chat, so it waits here. Answer with Reject and your answer as the note: the numbers of the options you pick, or your own words. Approve answers yes, or option 1 when the question has options.',
  };
};
