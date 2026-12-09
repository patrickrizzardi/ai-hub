# Scheduled agent starts: API

Reader: the engineer building the Scheduler page and the Inbox item against the server.

The owner sets up jobs that start an agent on a schedule. Each run is an ordinary session. The
shapes are the valibot schemas in `shared/validation/Scheduler.ts` (the source of truth for every
field); the rules are in `server/modules/scheduler/`; routes in `server/transport/http/scheduler.ts`.
Every route acts as the owner and answers 404 for another user's job or run. Times are ISO text.

## Schedules

A job's `schedule` is one object whose `kind` picks its fields, read in the job's own `timeZone`
(an IANA name; send the browser's, `Intl.DateTimeFormat().resolvedOptions().timeZone`).

| kind          | fields                                                    | meaning                                                               |
| ------------- | --------------------------------------------------------- | --------------------------------------------------------------------- |
| `once`        | `at`                                                      | one instant, in the future when saved; the job turns itself off after |
| `hourly`      | `minute` 0-59                                             | every hour at that minute past                                        |
| `everyNHours` | `hours` 1-2160, `startAt`                                 | every N elapsed hours from the start (daylight saving never moves it) |
| `daily`       | `time` `HH:mm`                                            | every day                                                             |
| `weekly`      | `time`, `weekdays` (0 Sunday to 6 Saturday, at least one) | on those days                                                         |
| `monthly`     | `time`, `dayOfMonth` 1-31 or `'last'`                     | days 29-31 run on the month's last day in a shorter month             |
| `cron`        | `expression`, five fields                                 | read by croner; both day fields given means either matches            |

`shared/utils/schedule.ts` exports `nextDue(schedule, timeZone, after)` and `cronProblem(expression)`
for the picker's "Next run" line and the refusal under a bad expression: the same code the server
runs. A wall-clock time the clock skips (spring forward) runs once, after the gap; one it repeats
(fall back) runs at its first pass.

## Routes

| route                              | answers                                                                                                                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /scheduled-jobs`              | `ScheduledJobView[]`, by name                                                                                                                                               |
| `POST /scheduled-jobs`             | 201 `ScheduledJobView`. Body `ScheduledJobInput`: `name`, `agentId`, `projectId` (null: no project), `brief`, `schedule`, `timeZone`, `enabled` (default true)              |
| `GET /scheduled-jobs/:id`          | `ScheduledJobView`                                                                                                                                                          |
| `PATCH /scheduled-jobs/:id`        | `ScheduledJobView`. Any of the input fields; `schedule` and `timeZone` go together. `enabled` is the on/off switch                                                          |
| `DELETE /scheduled-jobs/:id`       | 204; the job's runs stay in History (`jobId` null), see Runs                                                                                                                |
| `POST /scheduled-jobs/:id/run-now` | `ScheduledRunDetail`, the run started; works on an off job                                                                                                                  |
| `POST /scheduled-jobs/preview`     | `{ nextRunAt: string[] }`, the next 3 due times of `{ schedule, timeZone }`                                                                                                 |
| `GET /scheduled-runs`              | History: `ScheduledRunView[]`, newest first. Query `jobId`, `status`, `outcome`, `since` (ISO), `before` (a run id, for the next page), `limit` (default 100, max 500)      |
| `GET /scheduled-runs/stats`        | the By job table: `JobStatsRow[]`, one per job with runs, and one per name for the runs of deleted jobs (`jobId` null). Query `since` (Last 7 or 30 days; none is all time) |
| `GET /scheduled-runs/inbox`        | `ScheduledRunDetail[]`, the Inbox items. Query `state` `open` (default), `read` or `all`                                                                                    |
| `GET /scheduled-runs/:id`          | `ScheduledRunDetail`                                                                                                                                                        |
| `POST /scheduled-runs/:id/read`    | `ScheduledRunDetail` with `inboxState` `read`: the Inbox item's Done. 409 for a run that is not in the Inbox                                                                |

Errors: 400 with `issues: [{ path, message }]` (a schedule with no next run answers on `schedule`;
a project not attached to the agent on `projectId`), 404, and 409 `{ error }` for Run now while the
job's run is going (`A run of this job is still going`), while Pause all is on (`Pause all is on, so
nothing starts. Resume all first, then Run now.`) or when no place under the running-agents
limit is free (the message says how many are running; nothing is queued).

## Job view

`ScheduledJobView` adds to the input fields: `agentName`, `projectName`, `nextRunAt` (null while off
and for a once job that has fired), `finished` (a once job that ran), `running` and `runningSessionId`
(a run is waiting or going), `warning` (set while the job's latest run was skipped: `runId`, `dueAt`,
the blocking run and its session, and `blockedByStartedAt`, null when that run was still waiting for
a place, and `reason`, the text of a skip that was not a run still going: `Pause all was on`) and `counts` (`runs`, `nothingFound`, `reportedFindings`, `madeChanges`, `unfinished` for
unreported and failed runs, `skipped`, `missed`, `averageTokens`). Skipped and missed runs have no
outcome and no tokens, so the three outcome counts and the average leave them out.

## Runs

Deleting a job leaves its runs in History. A run keeps its own copy of the job's name, agent name and
project name (taken when the run is made and again when the job is deleted), so a run whose job is
gone has `jobId` null and still reads properly: `jobName`, `agentName` and `projectName` come from
the copy. A run that was only waiting for a place when its job went is removed with it, as nothing
started. Deleting a job's agent or project deletes the job the same way. The Inbox item of such a run
has no job to open; History's `jobId` filter takes ids of jobs that exist.

`status`: `ran`, `skipped` (the previous run was still going or waiting, or Pause all was on) or
`missed` (the hub was down when due; one row per gap, never a late start). While Pause all is on
(sessions/allHold.ts) the sweep logs each due job as `skipped` with `skipReason` `Pause all was on`
(null for a skip because of a run still going), moves its next run on (a once job turns itself off)
and starts nothing. A run already waiting for a place stays waiting, and the first sweep after
Resume all starts it. For `ran`, `phase` is `waiting` (for a place
under the agent limit; the sweep retries every 30 s), `running` (until no session of the dispatch
tree is running and the last run in it ended 30 s ago) or `settled`. At settlement, once:

- `outcome`: `nothingFound`, `reportedFindings`, `madeChanges` (from the last `OUTCOME:` line of
  the root session's closing reply: a value that starts with the outcome, any case, ends at a word
  boundary, so `Nothing found.` counts and text after it is ignored), `unreported` (no valid line) or `failed` (the run errored, was
  stopped or stalled, or could not be started; `error` says why).
- `assumptions`: the lines under `ASSUMPTIONS:`; `report` is the whole closing reply.
- The tree's figures: `agentCount` (sessions), `totalTokens` (input, output, cache read, cache
  creation), `costMicros`, `peakContextTokens` with the agent (`peakContextAgentName`) and its
  `peakContextWindow`. While a run has a session but has not settled these are read live; the
  `phase` tells which. Spend after settlement (a later message to the session) is not added.
- `inboxState`: `open` for every outcome but `nothingFound`, until the owner marks it `read`.

The hub appends to the job's brief a block saying the run is unattended, that nobody can answer, to
go ahead on stated assumptions, and to end the reply with the `OUTCOME:` and `ASSUMPTIONS:` lines.
The brief also carries the start time of the job's previous run.

## Live updates

A job or run that changes after a response reaches the owner's socket as
`{ type: 'rowUpdated', kind: 'scheduledJob', row: ScheduledJobView }` and
`{ type: 'rowUpdated', kind: 'scheduledRun', row: ScheduledRunDetail }`: a run started, settled or
marked read, a run skipped or missed, the next run moved. A job created by an agent's tool reaches
the socket as `scheduledJob`, and any delete (route or tool) as
`{ type: 'rowUpdated', kind: 'scheduledJobRemoved', row: { id } }`, which the client drops from its
list. The client reloads over GET on page load and after every reconnect.

## Agent tools

Agents manage the same jobs through nine hub tools, each one attached to an agent on its Tools tab
(off until ticked). They call the store the routes call (`modules/scheduler`) and parse their input
with the schemas of `shared/validation/Scheduler.ts`, so the fields, limits and refusals above
apply as they are; a refusal reaches the agent as text naming the field. The tool layer is
`server/modules/claude/tools/scheduler.ts`, the operations `server/modules/sessions/hubScheduler.ts`.

| Tool                    | Route it matches                   | Input                                                                                                          |
| ----------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `list_scheduled_jobs`   | `GET /scheduled-jobs`              | none                                                                                                           |
| `read_scheduled_job`    | `GET /scheduled-jobs/:id`          | `jobId`                                                                                                        |
| `create_scheduled_job`  | `POST /scheduled-jobs`             | `name`, `agentId`, `projectId` (or null), `brief`, `schedule`, `timeZone`, `enabled`?                          |
| `update_scheduled_job`  | `PATCH /scheduled-jobs/:id`        | `jobId` and any of the create fields; `schedule` and `timeZone` together; `enabled` switches the job on or off |
| `delete_scheduled_job`  | `DELETE /scheduled-jobs/:id`       | `jobId`; answers the job as it was                                                                             |
| `run_scheduled_job_now` | `POST /scheduled-jobs/:id/run-now` | `jobId`                                                                                                        |
| `preview_schedule`      | `POST /scheduled-jobs/preview`     | `schedule`, `timeZone`                                                                                         |
| `read_scheduled_runs`   | `GET /scheduled-runs`              | `jobId`, `status`, `outcome`, `since`, `before`, `limit`, all optional                                         |
| `read_scheduled_run`    | `GET /scheduled-runs/:id`          | `runId`                                                                                                        |

**Who may write.** The reads cover every job and run of the owner. A create, update, delete or Run
now is allowed only when the job's agent is the caller or an agent its delegate lines reach at any
depth (`delegateClosure`, `modules/org/reach.ts`), checked on the job's agent before and after the
change, so a job cannot be handed to an agent outside that reach. Consult lines and lines pointing up
grant nothing. The check on an existing job runs inside the store's row lock (the `guard` argument
of `updateJob`, `deleteJob` and `runNow`; the routes pass none). The project must be attached to the
job's agent, as for the routes. Another user's job or run answers "No such scheduled job" or "No
such scheduled run".
