import type { RouteGroup } from 'yinzerflow';
import * as v from 'valibot';
import {
  LessonQuerySchema,
  LessonSendSchema,
  LessonUpdateSchema,
} from '../../../shared/validation/Lesson';
import type { LessonView } from '../../../shared/validation/Lesson';
import { findLesson, findLessons, updateLesson } from '../../modules/board/lessons';
import { sendLesson } from '../../modules/board/lessonSend';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /lessons: the owner's lessons (shared/validation/Lesson.ts has the shapes, the routes and the
 * status moves; modules/board/lessons.ts the rules). A PATCH answers with the lesson whole, which
 * the client swaps into its state, and reaches the owner's other clients as a rowUpdated `lesson`.
 * A stale version, or a move the lesson's status cannot take, answers 409 with `{ error, current }`.
 * POST /lessons/:id/send approves the lesson if it needs it and sends it to one of the owner's
 * sessions or a new session of one of their agents, once (modules/board/lessonSend.ts has the
 * order and what a failure leaves); it answers with the lesson whole, sent, and every refusal after
 * the target check is a 409 with `current`.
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

  api.post('/lessons/:id/send', async (ctx: AuthedContext): Promise<LessonView> =>
    sendLesson(ctx.state.userId, idParam(ctx), v.parse(LessonSendSchema, ctx.request.body)),
  );
};
