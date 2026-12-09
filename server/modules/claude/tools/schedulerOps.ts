import type {
  SchedulePreview,
  ScheduledJobView,
  ScheduledRunDetail,
  ScheduledRunView,
} from '../../../../shared/validation/Scheduler';

/*
 * The ops behind the scheduled-job tools (scheduler.ts), part of HubOps (contract.ts), made in
 * sessions/hubScheduler.ts over modules/scheduler. Fields arrive as the model sent them and are
 * parsed there with the schemas of shared/validation/Scheduler.ts, the ones the owner's routes use.
 */
export interface SchedulerOps {
  // every job of the owner, by name
  schedulerJobs: () => Promise<Array<ScheduledJobView>>;
  schedulerJob: (jobId: number) => Promise<ScheduledJobView>;
  // writes: allowed only for a job whose agent is the caller or one its delegate lines reach
  schedulerCreate: (fields: Record<string, unknown>) => Promise<ScheduledJobView>;
  schedulerUpdate: (request: {
    jobId: number;
    fields: Record<string, unknown>;
  }) => Promise<ScheduledJobView>;
  // answers the job as it was before it went
  schedulerDelete: (jobId: number) => Promise<ScheduledJobView>;
  schedulerRunNow: (jobId: number) => Promise<ScheduledRunDetail>;
  schedulerPreview: (fields: Record<string, unknown>) => Promise<SchedulePreview>;
  schedulerRuns: (fields: Record<string, unknown>) => Promise<Array<ScheduledRunView>>;
  schedulerRun: (runId: number) => Promise<ScheduledRunDetail>;
}
