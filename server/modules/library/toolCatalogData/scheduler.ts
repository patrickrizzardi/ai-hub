import type { MapEntry, PickerEntry } from './types';

// The tools for the owner's scheduled jobs (modules/scheduler).
export const SCHEDULER_TOOLS = {
  mcp__hub__list_scheduled_jobs: {
    category: 'scheduler',
    label: 'Scheduled Jobs List',
    description:
      'Lists every scheduled job of the owner with its agent, project, schedule and next run',
    useFor: "use for listing the owner's scheduled jobs",
    lookAlikes: [{ notFor: 'one job whole', instead: ['read_scheduled_job'] }],
  },
  mcp__hub__read_scheduled_job: {
    category: 'scheduler',
    label: 'Scheduled Job Read',
    description: 'Reads one scheduled job whole: its brief, schedule, next run and run counts',
    useFor: 'use for reading one scheduled job',
    lookAlikes: [
      { notFor: 'every job', instead: ['list_scheduled_jobs'] },
      { notFor: 'what its runs did', instead: ['read_scheduled_runs'] },
    ],
  },
  mcp__hub__create_scheduled_job: {
    category: 'scheduler',
    label: 'Scheduled Job Create',
    description:
      'Creates a scheduled job that starts an agent with a brief on a schedule, for the agent itself or one its delegate lines reach',
    useFor: 'use for creating a scheduled job',
    lookAlikes: [{ notFor: 'trying a schedule first', instead: ['preview_schedule'] }],
  },
  mcp__hub__update_scheduled_job: {
    category: 'scheduler',
    label: 'Scheduled Job Update',
    description:
      'Changes any field of a scheduled job: name, brief, schedule and time zone, agent, project, on or off; for the agent itself or one its delegate lines reach',
    useFor: 'use for changing a scheduled job',
    lookAlikes: [
      { notFor: 'removing it', instead: ['delete_scheduled_job'] },
      { notFor: 'a run now', instead: ['run_scheduled_job_now'] },
    ],
  },
  mcp__hub__delete_scheduled_job: {
    category: 'scheduler',
    label: 'Scheduled Job Delete',
    description:
      'Deletes a scheduled job, keeping its runs in History; for the agent itself or one its delegate lines reach',
    useFor: 'use for deleting a scheduled job',
    lookAlikes: [{ notFor: 'only stopping it', instead: ['update_scheduled_job'] }],
  },
  mcp__hub__run_scheduled_job_now: {
    category: 'scheduler',
    label: 'Scheduled Job Run Now',
    description:
      'Runs a scheduled job at once, off schedule, for the agent itself or one its delegate lines reach',
    useFor: 'use for running a scheduled job now',
    lookAlikes: [{ notFor: 'changing the job', instead: ['update_scheduled_job'] }],
  },
  mcp__hub__preview_schedule: {
    category: 'scheduler',
    label: 'Schedule Preview',
    description: 'Shows the next due times of a schedule in a time zone without saving anything',
    useFor: 'use for checking when a schedule would run',
    lookAlikes: [{ notFor: 'saving it', instead: ['create_scheduled_job'] }],
  },
  mcp__hub__read_scheduled_runs: {
    category: 'scheduler',
    label: 'Scheduled Runs List',
    description:
      "Lists the runs of the owner's scheduled jobs, newest first, with status and outcome",
    useFor: 'use for scheduled job run history',
    lookAlikes: [
      { notFor: "a job's settings", instead: ['read_scheduled_job'] },
      { notFor: "one run's report", instead: ['read_scheduled_run'] },
    ],
  },
  mcp__hub__read_scheduled_run: {
    category: 'scheduler',
    label: 'Scheduled Run Read',
    description: 'Reads one scheduled run whole: its report, assumptions, error and token totals',
    useFor: 'use for reading what one scheduled run reported',
    lookAlikes: [{ notFor: 'listing runs', instead: ['read_scheduled_runs'] }],
  },
} satisfies Record<string, MapEntry | PickerEntry>;
