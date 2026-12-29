import { QUESTION_ANSWER_MAX } from '../../../shared/validation/SessionQuestion';
import { answerQuestion, openQuestionIdOf } from './ownerQuestions';
import { QuestionError } from './questionError';

export const answerOpenQuestionInChat = async (
  userId: number,
  sessionId: string,
  text: string,
): Promise<{ answered: true } | { answered: false; refusal: string | null }> => {
  const questionId = await openQuestionIdOf(userId, sessionId);
  if (questionId === null) return { answered: false, refusal: null };
  if (text.trim().length > QUESTION_ANSWER_MAX) {
    return {
      answered: false,
      refusal: `Your answer is at most ${QUESTION_ANSWER_MAX} characters.`,
    };
  }
  try {
    await answerQuestion(userId, questionId, { picked: [], text }, { typedInChat: true });
    return { answered: true };
  } catch (error) {
    if (!(error instanceof QuestionError)) throw error;
    return { answered: false, refusal: error.kind === 'invalid' ? error.message : null };
  }
};
