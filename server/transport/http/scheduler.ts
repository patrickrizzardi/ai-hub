import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import * as v from 'valibot';
import {
  HistoryQuerySchema,
  InboxQuerySchema,
  ScheduledJobInputSchema,
  ScheduledJobUpdateSchema,
  SchedulePreviewInputSchema,
  StatsQuerySchema,
} from '../../../shared/validation/Scheduler';
import type {
  JobStatsRow,
  SchedulePreview,
  ScheduledJobView,
  ScheduledRunDetail,
  ScheduledRunView,
} from '../../../shared/validation/Scheduler';
import {
  findHistory,
  findInboxItems,
  findRun,
  findStats,
  markRunRead,
} from '../../modules/scheduler/history';
import {
  createJob,
  deleteJob,
  findJob,
  findJobs,
  previewSchedule,
  updateJob,
} from '../../modules/scheduler/jobs';
import { runNow } from '../../modules/scheduler/runNow';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /scheduled-jobs and /scheduled-runs: the owner's scheduled agent starts (the shapes and rules are
 * in shared/validation/Scheduler.ts, docs/scheduler-api.md; modules/scheduler the store). Every
 * route acts as the owner and filters on the owner's id, so another user's job or run answers 404
 * like a missing one. A create answers 201 with the job whole, an update the job whole; Run now
 * answers the run, and 409 while the job's run is going or when no place under the agent limit is
 * free. Later changes (a run settling, the next run moving) reach the owner's clients as rowUpdated
 * messages of kind scheduledJob and scheduledRun.
 */
export const registerSchedulerRoutes = (api: RouteGroup): void => {
  api.get('/scheduled-jobs', async (ctx: AuthedContext): Promise<Array<ScheduledJobView>> =>
    findJobs(ctx.state.userId),
  );

  api.post('/scheduled-jobs', async (ctx: AuthedContext): Promise<ScheduledJobView> => {
    const job = await createJob(
      ctx.state.userId,
      v.parse(ScheduledJobInputSchema, ctx.request.body),
    );
    ctx.response.setStatusCode(httpStatusCode.created);
    return job;
  });

  api.post('/scheduled-jobs/preview', (ctx: AuthedContext): SchedulePreview => {
    const { schedule, timeZone } = v.parse(SchedulePreviewInputSchema, ctx.request.body);
    return previewSchedule(schedule, timeZone);
  });

  api.get('/scheduled-jobs/:id', async (ctx: AuthedContext): Promise<ScheduledJobView> =>
    findJob(ctx.state.userId, idParam(ctx)),
  );

  api.patch('/scheduled-jobs/:id', async (ctx: AuthedContext): Promise<ScheduledJobView> =>
    updateJob(ctx.state.userId, idParam(ctx), v.parse(ScheduledJobUpdateSchema, ctx.request.body)),
  );

  api.delete('/scheduled-jobs/:id', async (ctx: AuthedContext) => {
    await deleteJob(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.post('/scheduled-jobs/:id/run-now', async (ctx: AuthedContext): Promise<ScheduledRunDetail> =>
    runNow(ctx.state.userId, idParam(ctx)),
  );

  api.get('/scheduled-runs', async (ctx: AuthedContext): Promise<Array<ScheduledRunView>> =>
    findHistory(ctx.state.userId, v.parse(HistoryQuerySchema, ctx.request.query)),
  );

  api.get('/scheduled-runs/stats', async (ctx: AuthedContext): Promise<Array<JobStatsRow>> => {
    const { since } = v.parse(StatsQuerySchema, ctx.request.query);
    return findStats(ctx.state.userId, since);
  });

  api.get(
    '/scheduled-runs/inbox',
    async (ctx: AuthedContext): Promise<Array<ScheduledRunDetail>> => {
      const { state } = v.parse(InboxQuerySchema, ctx.request.query);
      return findInboxItems(ctx.state.userId, state);
    },
  );

  api.get('/scheduled-runs/:id', async (ctx: AuthedContext): Promise<ScheduledRunDetail> =>
    findRun(ctx.state.userId, idParam(ctx)),
  );

  api.post('/scheduled-runs/:id/read', async (ctx: AuthedContext): Promise<ScheduledRunDetail> =>
    markRunRead(ctx.state.userId, idParam(ctx)),
  );
};
