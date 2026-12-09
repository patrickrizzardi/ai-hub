import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  EVERY_N_HOURS_MAX,
  HISTORY_MAX_LIMIT,
  JOB_BRIEF_MAX,
  JOB_NAME_MAX,
  PREVIEW_TIMES,
  runStatuses,
  scheduledOutcomes,
} from '../../../../shared/validation/Scheduler';
import { escapePromptText } from '../../notes/promptText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import { sentFields } from './planEdit';
import { jobLine, jobText, jobsText, previewText, runText, runsText } from './schedulerText';

/*
 * The scheduled-job tools: an agent managing the owner's scheduled jobs (modules/scheduler, the
 * routes of transport/http/scheduler.ts), each tool one action. The reads cover every job of the
 * owner; a write is allowed for a job whose agent is the caller or one its delegate lines reach
 * (sessions/hubScheduler.ts). The text they share is in toolGroups/schedulerBlock.ts. Each is granted
 * by attaching it to the agent (shared/validation/Claude.ts attachedHubTools).
 */

const LIST_JOBS_DESCRIPTION =
  "List every scheduled job of the owner (read-only), by name: each one's jobId, on or off, agent, project, schedule and time zone, next run, and whether a run is going.";

const READ_JOB_DESCRIPTION =
  'Read one scheduled job whole (read-only): its brief, agent, project, schedule, time zone, next run, run counts and the warning a skipped run leaves. A missing job, or another user\'s, answers "No such scheduled job".';

const CREATE_JOB_DESCRIPTION =
  "Create a scheduled job: on its schedule the hub starts a session of the agent with the brief, in the project. A due time that arrives while the job's previous run is still going or waiting is skipped. Answers at once with the job as saved, its jobId and next run. Refused when the agent is not the owner's, the project is not attached to the agent, or the job is on and its schedule has no next run.";

const UPDATE_JOB_DESCRIPTION = `Change a scheduled job; send only the fields that change, at least one. This is also how a job is enabled or disabled (enabled), moved to other times (schedule with timeZone), or given another agent or project. A changed schedule, time zone or enabled works out the next run from now, so a job switched on again never runs for the time it was off; a changed name, brief, agent or project leaves the next run alone. A once job that has already run goes back on when you send it a new schedule and leave enabled out. A run already going carries on. Answers at once with the job as saved. Refused when the new agent is not the owner's, when the project is not attached to the agent the job will have, or when the job is on and the schedule has no next run.`;

const DELETE_JOB_DESCRIPTION =
  "Delete a scheduled job. Its runs stay in the owner's History under the job's last names; a run still waiting for a place is removed, and a run that is going or has finished stays. Answers with the job as it was.";

const RUN_NOW_DESCRIPTION =
  "Run a scheduled job now, whatever its schedule and also when it is off: starts a session of the job's agent with its brief and answers at once with the run as it stands (its session, once started). The schedule does not move. Refused while a run of the job is going or waiting, while the owner's Pause all is on, and when no place under the running-agents limit is free: it does not queue.";

const PREVIEW_DESCRIPTION = `Preview a schedule without saving it (read-only): its next ${PREVIEW_TIMES} due times from now, as ISO instants. A schedule that never runs, or a once time already past, answers that it has no next run.`;

const READ_RUNS_DESCRIPTION = `List the runs of the owner's scheduled jobs (read-only), newest first, each with its job, due time, status, outcome and session. The runs of a deleted job stay, under the job's last name. A page ends at limit runs; send the last run's id as before to read the next page.`;

const READ_RUN_DESCRIPTION =
  'Read one run of a scheduled job whole (read-only): its status, outcome, the agent\'s closing report, the assumptions it listed, why a failed run failed, and its token totals. The report is empty until the run settles. A missing run, or another user\'s, answers "No such scheduled run".';

const id = z.number().int().positive();

const jobId = id.describe('The job; list_scheduled_jobs gives the ids');

const weekdays = z.array(z.number().int().min(0).max(6)).min(1);

const scheduleInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), at: z.string() }),
  z.object({ kind: z.literal('hourly'), minute: z.number().int().min(0).max(59) }),
  z.object({
    kind: z.literal('everyNHours'),
    hours: z.number().int().min(1).max(EVERY_N_HOURS_MAX),
    startAt: z.string(),
  }),
  z.object({ kind: z.literal('daily'), time: z.string() }),
  z.object({ kind: z.literal('weekly'), time: z.string(), weekdays }),
  z.object({
    kind: z.literal('monthly'),
    time: z.string(),
    dayOfMonth: z.union([z.number().int().min(1).max(31), z.literal('last')]),
  }),
  z.object({ kind: z.literal('cron'), expression: z.string() }),
]);

const nameInput = z.string().min(1).max(JOB_NAME_MAX);
const briefInput = z.string().min(1).max(JOB_BRIEF_MAX);

const createInput = {
  name: nameInput.describe('What the owner sees the job called'),
  agentId: id.describe('The agent each run starts (list_agents or view_org gives the ids)'),
  projectId: id
    .nullable()
    .describe('The project each run starts in (list_projects); null starts it in no project'),
  brief: briefInput.describe('The message the agent is started with at every run'),
  schedule: scheduleInput.describe('When the job runs'),
  timeZone: z.string().describe('Time zone the schedule is read in'),
  enabled: z.boolean().optional().describe('Whether the job runs on its schedule; left out is on'),
};

const updateInput = {
  jobId,
  name: nameInput.optional().describe('The new name'),
  agentId: id.optional().describe('The new agent; it must be one you may assign jobs to'),
  projectId: id
    .nullable()
    .optional()
    .describe("The new project, one attached to the job's agent; null clears it"),
  brief: briefInput.optional().describe('The new brief'),
  schedule: scheduleInput.optional().describe('The new schedule; send it with timeZone'),
  timeZone: z
    .string()
    .optional()
    .describe('The time zone for the new schedule; send it with schedule'),
  enabled: z.boolean().optional().describe('true switches the job on, false off'),
};

const jobOnly = { jobId };

const previewInput = {
  schedule: scheduleInput.describe('The schedule to preview'),
  timeZone: z.string().describe('Time zone to read the schedule in'),
};

const runsInput = {
  jobId: id.optional().describe('Only the runs of this job'),
  status: z
    .enum(runStatuses)
    .optional()
    .describe(
      'Only runs with this status: skipped is a due time the hub did not start, missed one that came while the hub was down',
    ),
  outcome: z
    .enum(scheduledOutcomes)
    .optional()
    .describe(
      'Only runs with this outcome: unreported is a reply with no valid outcome line, failed a run that ended in an error, a stop or a stall',
    ),
  since: z.string().optional().describe('Only runs due at or after this ISO instant'),
  before: id.optional().describe('Only runs older than this run id, the last of the previous page'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(HISTORY_MAX_LIMIT)
    .optional()
    .describe("How many runs per page; left out is the hub's page size"),
};

const runOnly = { runId: id.describe('The run; read_scheduled_runs gives the ids') };

export const listScheduledJobsTool = (
  ops: HubOps,
): ReturnType<typeof tool<Record<string, never>>> =>
  tool(
    'list_scheduled_jobs',
    LIST_JOBS_DESCRIPTION,
    {},
    async () => {
      try {
        return toolText(jobsText(await ops.schedulerJobs()));
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );

export const readScheduledJobTool = (ops: HubOps): ReturnType<typeof tool<typeof jobOnly>> =>
  tool(
    'read_scheduled_job',
    READ_JOB_DESCRIPTION,
    jobOnly,
    async ({ jobId: wanted }) => {
      try {
        return toolText(jobText(await ops.schedulerJob(wanted)));
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );

export const createScheduledJobTool = (ops: HubOps): ReturnType<typeof tool<typeof createInput>> =>
  tool('create_scheduled_job', CREATE_JOB_DESCRIPTION, createInput, async (input) => {
    try {
      const job = await ops.schedulerCreate(sentFields(input));
      return toolText(`Created.\n${jobText(job)}`);
    } catch (error) {
      return failure('Create refused', error);
    }
  });

export const updateScheduledJobTool = (ops: HubOps): ReturnType<typeof tool<typeof updateInput>> =>
  tool(
    'update_scheduled_job',
    UPDATE_JOB_DESCRIPTION,
    updateInput,
    async ({ jobId: wanted, ...fields }) => {
      try {
        const job = await ops.schedulerUpdate({ jobId: wanted, fields: sentFields(fields) });
        return toolText(`Saved.\n${jobText(job)}`);
      } catch (error) {
        return failure('Change refused', error);
      }
    },
  );

export const deleteScheduledJobTool = (ops: HubOps): ReturnType<typeof tool<typeof jobOnly>> =>
  tool('delete_scheduled_job', DELETE_JOB_DESCRIPTION, jobOnly, async ({ jobId: wanted }) => {
    try {
      const job = await ops.schedulerDelete(wanted);
      return toolText(
        `Deleted job #${job.id} "${escapePromptText(job.name)}". It was: ${jobLine(job)}.`,
      );
    } catch (error) {
      return failure('Delete refused', error);
    }
  });

export const runScheduledJobNowTool = (ops: HubOps): ReturnType<typeof tool<typeof jobOnly>> =>
  tool('run_scheduled_job_now', RUN_NOW_DESCRIPTION, jobOnly, async ({ jobId: wanted }) => {
    try {
      return toolText(`Started.\n${runText(await ops.schedulerRunNow(wanted))}`);
    } catch (error) {
      return failure('Run refused', error);
    }
  });

export const previewScheduleTool = (ops: HubOps): ReturnType<typeof tool<typeof previewInput>> =>
  tool(
    'preview_schedule',
    PREVIEW_DESCRIPTION,
    previewInput,
    async (input) => {
      try {
        return toolText(previewText(await ops.schedulerPreview(input)));
      } catch (error) {
        return failure('Preview refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );

export const readScheduledRunsTool = (ops: HubOps): ReturnType<typeof tool<typeof runsInput>> =>
  tool(
    'read_scheduled_runs',
    READ_RUNS_DESCRIPTION,
    runsInput,
    async (filter) => {
      try {
        return toolText(runsText(await ops.schedulerRuns(sentFields(filter))));
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );

export const readScheduledRunTool = (ops: HubOps): ReturnType<typeof tool<typeof runOnly>> =>
  tool(
    'read_scheduled_run',
    READ_RUN_DESCRIPTION,
    runOnly,
    async ({ runId }) => {
      try {
        return toolText(runText(await ops.schedulerRun(runId)));
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
