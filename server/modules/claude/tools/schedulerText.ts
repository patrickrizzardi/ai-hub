import type {
  ScheduledJobView,
  ScheduledRunDetail,
  ScheduledRunView,
  SchedulePreview,
} from '../../../../shared/validation/Scheduler';
import { escapePromptText, neutralizePromptTags } from '../../notes/promptText';

/*
 * How the owner's scheduled jobs and their runs read to an agent (the tools of scheduler.ts): one
 * line per job or run, and the whole of one. Names and briefs are written by people, so they pass
 * through the prompt-text escapes.
 */

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const scheduleText = (schedule: ScheduledJobView['schedule']): string => {
  switch (schedule.kind) {
    case 'once':
      return `once at ${schedule.at}`;
    case 'hourly':
      return `hourly at minute ${schedule.minute}`;
    case 'everyNHours':
      return `every ${schedule.hours} hours from ${schedule.startAt}`;
    case 'daily':
      return `daily at ${schedule.time}`;
    case 'weekly':
      return `weekly at ${schedule.time} on ${schedule.weekdays.map((day) => WEEKDAY_NAMES[day] ?? day).join(', ')}`;
    case 'monthly':
      return `monthly at ${schedule.time} on ${schedule.dayOfMonth === 'last' ? 'the last day' : `day ${schedule.dayOfMonth}`}`;
    case 'cron':
      return `cron "${schedule.expression}"`;
    default:
      return schedule satisfies never;
  }
};

const stateText = (job: ScheduledJobView): string => {
  if (job.finished) return 'finished (a once job that has run)';
  return job.enabled ? 'on' : 'off';
};

export const jobLine = (job: ScheduledJobView): string =>
  [
    `#${job.id} "${escapePromptText(job.name)}": ${stateText(job)}`,
    `agent #${job.agentId} ${escapePromptText(job.agentName)}`,
    job.projectId === null
      ? 'no project'
      : `project #${job.projectId} ${escapePromptText(job.projectName ?? '')}`,
    `${scheduleText(job.schedule)} (${job.timeZone})`,
    `next run ${job.nextRunAt ?? 'none'}`,
    ...(job.running
      ? [`running now${job.runningSessionId === null ? '' : ` in session ${job.runningSessionId}`}`]
      : []),
  ].join(', ');

export const jobText = (job: ScheduledJobView): string => {
  const { counts, warning } = job;
  return [
    jobLine(job),
    `Brief:\n${neutralizePromptTags(job.brief)}`,
    `Runs: ${counts.runs} (nothing found ${counts.nothingFound}, reported findings ${counts.reportedFindings}, made changes ${counts.madeChanges}, unfinished ${counts.unfinished}, skipped ${counts.skipped}, missed ${counts.missed}); average tokens ${counts.averageTokens === null ? 'none yet' : Math.round(counts.averageTokens)}.`,
    ...(warning === null
      ? []
      : [
          `Last run skipped (run #${warning.runId}, due ${warning.dueAt}): ${warning.reason ?? `run ${warning.blockedByRunId === null ? 'deleted' : `#${warning.blockedByRunId}`} was still going`}.`,
        ]),
    `Created ${job.createdAt}, updated ${job.updatedAt}.`,
  ].join('\n');
};

export const jobsText = (jobs: ReadonlyArray<ScheduledJobView>): string =>
  jobs.length === 0
    ? 'The owner has no scheduled jobs.'
    : [`Scheduled jobs (${jobs.length}), by name:`, ...jobs.map((job) => `- ${jobLine(job)}`)].join(
        '\n',
      );

export const runLine = (run: ScheduledRunView): string =>
  [
    `run #${run.id} of ${run.jobId === null ? 'deleted job' : `job #${run.jobId}`} "${escapePromptText(run.jobName)}"`,
    `due ${run.dueAt}${run.manual ? ' (run now)' : ''}`,
    run.status === 'ran' ? `ran, ${run.phase ?? 'waiting'}` : run.status,
    ...(run.outcome === null ? [] : [`outcome ${run.outcome}`]),
    ...(run.sessionId === null ? [] : [`session ${run.sessionId}`]),
    ...(run.skipReason === null ? [] : [`skipped because ${escapePromptText(run.skipReason)}`]),
    ...(run.inboxState === null ? [] : [`inbox ${run.inboxState}`]),
  ].join(', ');

export const runsText = (runs: ReadonlyArray<ScheduledRunView>): string =>
  runs.length === 0
    ? 'No scheduled runs match.'
    : [
        `Scheduled runs (${runs.length}), newest first:`,
        ...runs.map((run) => `- ${runLine(run)}`),
      ].join('\n');

export const runText = (run: ScheduledRunDetail): string =>
  [
    runLine(run),
    `Agent ${escapePromptText(run.agentName)}, project ${run.projectName === null ? 'none' : escapePromptText(run.projectName)}.`,
    ...(run.startedAt === null ? [] : [`Started ${run.startedAt}.`]),
    ...(run.settledAt === null
      ? []
      : [
          `Settled ${run.settledAt}${run.durationMs === null ? '' : ` after ${run.durationMs} ms`}; ${run.agentCount ?? 0} agents, ${run.totalTokens ?? 0} tokens.`,
        ]),
    ...(run.assumptions.length === 0
      ? []
      : [
          `Assumptions:\n${run.assumptions.map((line) => `- ${neutralizePromptTags(line)}`).join('\n')}`,
        ]),
    ...(run.error === null ? [] : [`Error: ${neutralizePromptTags(run.error)}`]),
    ...(run.report === null ? [] : [`Report:\n${neutralizePromptTags(run.report)}`]),
  ].join('\n');

export const previewText = (preview: SchedulePreview): string =>
  preview.nextRunAt.length === 0
    ? 'This schedule has no next run.'
    : `Next runs: ${preview.nextRunAt.join(', ')}.`;
