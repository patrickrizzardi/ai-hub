import * as v from 'valibot';
import AgentModel from '../../database/models/Agent';
import {
  HistoryQuerySchema,
  ScheduledJobInputSchema,
  ScheduledJobUpdateSchema,
  SchedulePreviewInputSchema,
} from '../../../shared/validation/Scheduler';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { delegateClosure } from '../org/reach';
import { SchedulerError } from '../scheduler/errors';
import { findHistory, findRun } from '../scheduler/history';
import {
  createJob,
  deleteJob,
  findJob,
  findJobs,
  previewSchedule,
  updateJob,
} from '../scheduler/jobs';
import type { JobGuard } from '../scheduler/jobs';
import type { ScheduleInput, ScheduledRunDetail } from '../../../shared/validation/Scheduler';
import { issuesText } from '../validation/issueText';
import { stillGranted } from './hubGrant';

/*
 * The hub operations behind the scheduled-job tools (claude/tools/scheduler.ts), bound to the
 * calling session's user and agent: the identity comes from the run, never from the arguments, and
 * every call checks the tool's grant again first (hubGrant.ts). The reads cover every job and run of
 * the owner. A write (create, update, delete, Run now) is for a job whose agent is the caller or an
 * agent its delegate lines reach at any depth (org/reach.ts delegateClosure), the job's agent before
 * and after the change: an agent never assigns work up or sideways. The check on an existing job
 * runs inside the store's row lock (scheduler/jobs.ts JobGuard), so a job the owner has just handed
 * to another agent cannot be changed on a stale look. The input is parsed with the schemas of the
 * owner's routes, so a rule has one home.
 *
 * Run now is handed in by the transport (setRunScheduledJobNow, transport/app.ts) and not imported:
 * runNow.ts starts a session through dispatch.ts, which imports this file through
 * hubOpsElsewhere.ts, so an import here is a cycle (the way hubHandOff.ts gets handOffSession).
 */

type RunScheduledJobNow = (
  userId: number,
  jobId: number,
  guard: JobGuard,
) => Promise<ScheduledRunDetail>;

let runJobNow: RunScheduledJobNow | null = null;

export const setRunScheduledJobNow = (runNow: RunScheduledJobNow): void => {
  runJobNow = runNow;
};

type Caller = HubCaller & { agentId: number };

type SchedulerOpNames =
  | 'schedulerJobs'
  | 'schedulerJob'
  | 'schedulerCreate'
  | 'schedulerUpdate'
  | 'schedulerDelete'
  | 'schedulerRunNow'
  | 'schedulerPreview'
  | 'schedulerRuns'
  | 'schedulerRun';

const asToolError = (error: unknown): unknown => {
  if (error instanceof SchedulerError) {
    return new HubToolError(
      error.issues.length === 0
        ? error.message
        : `${error.message}: ${error.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`,
    );
  }
  if (error instanceof v.ValiError) return new HubToolError(issuesText(error.issues));
  return error;
};

const guarded = async <T>(
  caller: Caller,
  tool: Parameters<typeof stillGranted>[1],
  work: () => Promise<T>,
): Promise<T> => {
  await stillGranted(caller, tool);
  try {
    return await work();
  } catch (error) {
    throw asToolError(error);
  }
};

const agentNamed = async (userId: number, agentId: number): Promise<string> => {
  const agent = await AgentModel.findOne({ attributes: ['name'], where: { id: agentId, userId } });
  return agent === null ? `agent #${agentId}` : `agent #${agentId} ${agent.name}`;
};

// Refuses an agent the caller is not and its delegate lines do not reach, naming it and the job.
const assertMayAssign = async (caller: Caller, agentId: number, subject: string): Promise<void> => {
  if ((await delegateClosure(caller.userId, caller.agentId)).has(agentId)) return;
  throw new HubToolError(
    `${subject} ${await agentNamed(caller.userId, agentId)}, which is not you or an agent your delegate lines reach, so you may not create, change, run or delete its scheduled jobs`,
  );
};

const guardOf =
  (caller: Caller, jobId: number): JobGuard =>
  async ({ before, after }) => {
    await assertMayAssign(caller, before, `Job ${jobId} belongs to`);
    if (after !== before) await assertMayAssign(caller, after, `Job ${jobId} would go to`);
  };

const previewArguments = (fields: Record<string, unknown>): [ScheduleInput, string] => {
  const { schedule, timeZone } = v.parse(SchedulePreviewInputSchema, fields);
  return [schedule, timeZone];
};

// The history query's numbers are query-string text in the owner's routes; the tool sends numbers.
const asQueryText = (fields: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      typeof value === 'number' ? String(value) : value,
    ]),
  );

export const schedulerOps = (caller: Caller): Pick<HubOps, SchedulerOpNames> => ({
  schedulerJobs: async () =>
    guarded(caller, 'mcp__hub__list_scheduled_jobs', async () => findJobs(caller.userId)),
  schedulerJob: async (jobId) =>
    guarded(caller, 'mcp__hub__read_scheduled_job', async () => findJob(caller.userId, jobId)),
  schedulerCreate: async (fields) =>
    guarded(caller, 'mcp__hub__create_scheduled_job', async () => {
      const input = v.parse(ScheduledJobInputSchema, fields);
      await assertMayAssign(caller, input.agentId, 'The job would belong to');
      return createJob(caller.userId, input);
    }),
  schedulerUpdate: async ({ jobId, fields }) =>
    guarded(caller, 'mcp__hub__update_scheduled_job', async () =>
      updateJob(caller.userId, jobId, v.parse(ScheduledJobUpdateSchema, fields), {
        guard: guardOf(caller, jobId),
      }),
    ),
  schedulerDelete: async (jobId) =>
    guarded(caller, 'mcp__hub__delete_scheduled_job', async () => {
      const job = await findJob(caller.userId, jobId);
      await deleteJob(caller.userId, jobId, guardOf(caller, jobId));
      return job;
    }),
  schedulerRunNow: async (jobId) =>
    guarded(caller, 'mcp__hub__run_scheduled_job_now', async () => {
      if (runJobNow === null) throw new Error('Run now was not handed to the scheduler tools');
      return runJobNow(caller.userId, jobId, guardOf(caller, jobId));
    }),
  schedulerPreview: async (fields) =>
    guarded(caller, 'mcp__hub__preview_schedule', async () =>
      Promise.resolve(previewSchedule(...previewArguments(fields))),
    ),
  schedulerRuns: async (fields) =>
    guarded(caller, 'mcp__hub__read_scheduled_runs', async () =>
      findHistory(caller.userId, v.parse(HistoryQuerySchema, asQueryText(fields))),
    ),
  schedulerRun: async (runId) =>
    guarded(caller, 'mcp__hub__read_scheduled_run', async () => findRun(caller.userId, runId)),
});
