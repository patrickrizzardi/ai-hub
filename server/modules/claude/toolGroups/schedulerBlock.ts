import type { ToolBlock } from './toolBlocks';

const SCHEDULE_TOOLS = ['create_scheduled_job', 'update_scheduled_job', 'preview_schedule'];

const WRITE_TOOLS = [
  'create_scheduled_job',
  'update_scheduled_job',
  'delete_scheduled_job',
  'run_scheduled_job_now',
];

const SCHEDULE_KINDS = `A schedule is its kind and that kind's fields, read in the time zone sent with it, an IANA name such as Europe/London. once: at, an ISO instant still in the future; the job turns itself off after it runs. hourly: minute past every hour. everyNHours: hours between runs, counted from startAt. daily: time as HH:mm. weekly: time and weekdays, 0 Sunday to 6 Saturday. monthly: time and dayOfMonth, a day or "last"; a day a short month lacks runs on that month's last day. cron: expression, five fields (minute hour day-of-month month day-of-week). A time zone or schedule the hub cannot read is refused naming the field.`;

const WHO_MAY = `A job is created, changed, run or deleted only when its agent, before and after the change, is you or an agent your delegate lines reach at any depth; any other job is refused, naming its agent. The job's project must be one attached to its agent. The owner's open Scheduler page shows the change at once.`;

export const schedulerBlock: ToolBlock = {
  id: 'schedulerTools',
  version: 1,
  sections: [
    { tools: SCHEDULE_TOOLS, text: SCHEDULE_KINDS },
    { tools: WRITE_TOOLS, text: WHO_MAY },
  ],
};
