import type { RouteGroup } from 'yinzerflow';
import type {
  SessionQuestionList,
  SessionQuestionView,
} from '../../../shared/validation/SessionQuestion';
import { answerQuestion, listQuestions } from '../../modules/sessions/ownerQuestions';
import type { AuthedContext } from '../hooks/auth';

/*
 * The questions agents ask the owner in their sessions (shared/validation/SessionQuestion.ts has
 * the contract; modules/sessions/ownerQuestions.ts the rules): list a session's, and answer one.
 * Each answers 404 for a session or question that is not the caller's.
 */
export const registerQuestionRoutes = (api: RouteGroup): void => {
  api.get('/sessions/:id/questions', async (ctx: AuthedContext): Promise<SessionQuestionList> => ({
    questions: await listQuestions(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  }));

  api.post('/questions/:id/answer', async (ctx: AuthedContext): Promise<SessionQuestionView> =>
    answerQuestion(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.body),
  );
};
