import { BANK } from '../../../../shared/planning/brainstorm';
import type { PlanSessionView } from '../../../../shared/validation/PlanSession';

export const BANK_HEADING =
  "The owner's question bank, optional, answer any by its key with plan_answer:";

export const bankLines = (session: Pick<PlanSessionView, 'status' | 'answers'>): Array<string> => {
  if (session.status !== 'open') return [];
  const answered = new Set(session.answers.map((answer) => answer.questionKey));
  const unanswered = BANK.filter((question) => !answered.has(question.key));
  return unanswered.length === 0
    ? []
    : [BANK_HEADING, ...unanswered.map((question) => `${question.key} ${question.ask}`)];
};
