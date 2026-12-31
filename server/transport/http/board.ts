import type { RouteGroup } from 'yinzerflow';
import * as v from 'valibot';
import {
  BoardGrantsPutSchema,
  BoardPlanCreateSchema,
  BoardPlanUpdateSchema,
  TaskCreateSchema,
  TaskMoveSchema,
  TaskTodoCreateSchema,
  TaskTodoUpdateSchema,
  TaskUpdateSchema,
} from '../../../shared/validation/Board';
import type {
  BoardGrantView,
  BoardPlanPageView,
  BoardView,
  TaskEventView,
  TaskTodoRemoved,
  TaskTodoView,
  TaskView,
} from '../../../shared/validation/Board';
import type { PlanPlanningView } from '../../../shared/validation/PlanPlanning';
import type { PlanReviewRow } from '../../../shared/validation/PlanReview';
import { findGrants, replaceGrants } from '../../modules/board/grants';
import { moveTask } from '../../modules/board/moves';
import { createPlan, findPlan, updatePlan } from '../../modules/board/plans';
import { findPlanPlanning } from '../../modules/board/planPlanning';
import { findPlanReviews } from '../../modules/board/planReviews';
import { findBoard, findHistory, findWaiting } from '../../modules/board/reads';
import { createTask, updateTask } from '../../modules/board/tasks';
import { addTodo, changeTodo, removeTodo } from '../../modules/board/todos';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';
import { POSITIVE_INTEGER_PATTERN } from '../../../shared/utils/patterns';

/*
 * /board, /tasks, /todos and /plans: the owner's task board (shared/validation/Board.ts has the
 * shapes and the routes; modules/board/ the rules). Each write answers with the row whole, which
 * the client swaps into its state, and the rows it changed reach the owner's other clients as
 * rowUpdated frames. A stale version, a refused move and a dependency cycle answer 409 with
 * `{ error, current }`. Every route here acts as the owner; the agents' route is the hub tools.
 */

const BoardQuerySchema = v.object({
  project: v.optional(
    v.union([
      v.literal('none'),
      v.pipe(
        v.string(),
        v.regex(POSITIVE_INTEGER_PATTERN, 'Must be a project id or "none"'),
        v.transform(Number),
        v.safeInteger(),
      ),
    ]),
  ),
});

export const registerBoardRoutes = (api: RouteGroup): void => {
  api.get('/board', async (ctx: AuthedContext): Promise<BoardView> => {
    const { project } = v.parse(BoardQuerySchema, ctx.request.query);
    return findBoard(ctx.state.userId, project);
  });

  api.get('/board/waiting', async (ctx: AuthedContext): Promise<Array<TaskView>> =>
    findWaiting(ctx.state.userId),
  );

  api.get('/board/grants', async (ctx: AuthedContext): Promise<Array<BoardGrantView>> =>
    findGrants(ctx.state.userId),
  );

  api.put('/board/grants', async (ctx: AuthedContext): Promise<Array<BoardGrantView>> =>
    replaceGrants(ctx.state.userId, v.parse(BoardGrantsPutSchema, ctx.request.body)),
  );

  api.get('/tasks/:id/history', async (ctx: AuthedContext): Promise<Array<TaskEventView>> =>
    findHistory(ctx.state.userId, idParam(ctx)),
  );

  api.post('/tasks', async (ctx: AuthedContext): Promise<TaskView> =>
    createTask(ctx.state.userId, { kind: 'owner' }, v.parse(TaskCreateSchema, ctx.request.body)),
  );

  api.patch('/tasks/:id', async (ctx: AuthedContext): Promise<TaskView> =>
    updateTask(ctx.state.userId, idParam(ctx), v.parse(TaskUpdateSchema, ctx.request.body)),
  );

  api.post('/tasks/:id/move', async (ctx: AuthedContext): Promise<TaskView> => {
    const { to, ...rest } = v.parse(TaskMoveSchema, ctx.request.body);
    return moveTask(ctx.state.userId, { kind: 'owner' }, idParam(ctx), { to, ...rest });
  });

  api.post('/tasks/:id/todos', async (ctx: AuthedContext): Promise<TaskTodoView> =>
    addTodo(ctx.state.userId, idParam(ctx), v.parse(TaskTodoCreateSchema, ctx.request.body)),
  );

  api.patch('/todos/:id', async (ctx: AuthedContext): Promise<TaskTodoView> =>
    changeTodo(ctx.state.userId, idParam(ctx), v.parse(TaskTodoUpdateSchema, ctx.request.body)),
  );

  api.delete('/todos/:id', async (ctx: AuthedContext): Promise<TaskTodoRemoved> =>
    removeTodo(ctx.state.userId, idParam(ctx)),
  );

  api.get('/board/reviews', async (ctx: AuthedContext): Promise<Array<PlanReviewRow>> =>
    findPlanReviews(ctx.state.userId),
  );

  api.get('/plans/:id', async (ctx: AuthedContext): Promise<BoardPlanPageView> =>
    findPlan(ctx.state.userId, idParam(ctx)),
  );

  api.get('/plans/:id/planning', async (ctx: AuthedContext): Promise<PlanPlanningView> =>
    findPlanPlanning(ctx.state.userId, idParam(ctx)),
  );

  api.post('/plans', async (ctx: AuthedContext): Promise<BoardPlanPageView> =>
    createPlan(ctx.state.userId, v.parse(BoardPlanCreateSchema, ctx.request.body)),
  );

  api.patch('/plans/:id', async (ctx: AuthedContext): Promise<BoardPlanPageView> =>
    updatePlan(ctx.state.userId, idParam(ctx), v.parse(BoardPlanUpdateSchema, ctx.request.body)),
  );
};
