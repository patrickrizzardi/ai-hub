import type { RouteGroup } from 'yinzerflow';
import type {
  SessionQuestionList,
  SessionQuestionView,
} from '../../../shared/validation/SessionQuestion';
import type { LibraryChangeDetail } from '../../../shared/validation/LibraryChange';
import { answerQuestion, listQuestions } from '../../modules/sessions/ownerQuestions';
import { listSessionRequests } from '../../modules/sessions/sshAccessDecisions';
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

  // the SSH access requests a session's agent made, whole, oldest first: the chat's cards
  // (shared/validation/SshAccess.ts)
  api.get(
    '/sessions/:id/ssh-access-requests',
    async (ctx: AuthedContext): Promise<Array<LibraryChangeDetail>> =>
      listSessionRequests(ctx.state.userId, ctx.request.params?.['id'] ?? ''),
  );

  api.post('/questions/:id/answer', async (ctx: AuthedContext): Promise<SessionQuestionView> =>
    answerQuestion(ctx.state.userId, ctx.request.params?.['id'] ?? '', ctx.request.body),
  );
};
