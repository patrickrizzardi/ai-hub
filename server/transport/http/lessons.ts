import type { RouteGroup } from 'yinzerflow';
import * as v from 'valibot';
import { LessonQuerySchema, LessonUpdateSchema } from '../../../shared/validation/Lesson';
import type { LessonView } from '../../../shared/validation/Lesson';
import { findLesson, findLessons, updateLesson } from '../../modules/board/lessons';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /lessons: the owner's lessons (shared/validation/Lesson.ts has the shapes, the routes and the
 * status moves; modules/board/lessons.ts the rules). A PATCH answers with the lesson whole, which
 * the client swaps into its state, and reaches the owner's other clients as a rowUpdated `lesson`.
 * A stale version, or a move the lesson's status cannot take, answers 409 with `{ error, current }`.
 * Every route here acts as the owner; agents record and review lessons through the hub tools.
 */

export const registerLessonRoutes = (api: RouteGroup): void => {
  api.get('/lessons', async (ctx: AuthedContext): Promise<Array<LessonView>> => {
    const { status, plan } = v.parse(LessonQuerySchema, ctx.request.query);
    return findLessons(ctx.state.userId, { status, planId: plan });
  });

  api.get('/lessons/:id', async (ctx: AuthedContext): Promise<LessonView> =>
    findLesson(ctx.state.userId, idParam(ctx)),
  );

  api.patch('/lessons/:id', async (ctx: AuthedContext): Promise<LessonView> =>
    updateLesson(ctx.state.userId, idParam(ctx), v.parse(LessonUpdateSchema, ctx.request.body)),
  );
};
