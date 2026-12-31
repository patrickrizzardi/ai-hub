import * as v from 'valibot';
import { POSITIVE_INTEGER_PATTERN } from '../utils/patterns';

/*
 * Resource use (the Usage page's Machine tab, server/modules/resourceUsage): the CPU and memory the
 * hub's sessions and the project services' containers use, per project, live and over the past
 * week. Read-only, and the signed-in user's own: a project, session or service of another user is
 * never in an answer, and a project that is not the caller's answers 404, as one that does not exist.
 *
 *   GET /api/v1/resource-usage                                       ResourceUsageLive
 *   GET /api/v1/resource-usage/history?projectId=&from=&to=          ResourceUsageHistory
 *
 * Websocket (/api/v1/ws, Socket.ts). The client sends `resourceWatch` and is answered with
 * `resourceWatching`; from then on it receives, after each finished sampler cycle (every
 * RESOURCE_SAMPLE_INTERVAL_MS), a `resourceUsage` message: `{ type: 'rowUpdated', kind:
 * 'resourceUsage', row: ResourceUsageLive, minuteClosed }`, the row being what GET
 * /api/v1/resource-usage answers with for that user at that moment. `minuteClosed` is true when
 * that cycle closed a minute and wrote its history rows: the client then reads
 * GET /api/v1/resource-usage/history again. `resourceUnwatch`, or the connection closing, ends it;
 * a connection that never sent `resourceWatch` receives none, and watching twice is one watch.
 * Messages can be missed; the GET answers are the truth, read on page load and after a reconnect.
 * Neither message is in RowUpdated.ts's union: they go to the watching connections, not the owner's
 * channel. The client sends `{ type: 'resourceWatch' }` and `{ type: 'resourceUnwatch' }`, the
 * server answers `{ type: 'resourceWatching' }`.
 *
 * What is measured, where, and how:
 *  - a session: the processes of its run (the sandbox, the Claude CLI, every tool and test it
 *    started), found by walking the hub's /proc by parent pid from the run's sandbox process. Its
 *    memory is the resident set summed over them. A session with no run going is not listed.
 *  - a service: its container, read from the services daemon's stats. Memory is what the container
 *    uses without the page cache the kernel can take back (as `docker stats` shows).
 *  - the machine: /proc/stat and /proc/meminfo, which show the host's whole machine from inside the
 *    hub's container (the hub's container has no virtualised /proc).
 *  - CPU is `cores`: CPU seconds used per second over the time between two readings, so 2.5 is two
 *    and a half cores busy. A percentage of the machine is cores over machine.cores. The first
 *    reading after the hub starts reads 0 CPU (there is no earlier reading to take a difference from).
 *    CPU a process used and then left (a short command that ended between two readings) is counted
 *    through its parent, which collects it when it ends.
 *
 * Live: the latest reading, taken `sampledAt` (ISO, within about 5 s; null when none has been taken
 * since the hub started, with `projects` empty). A source that could not be read is named in
 * `problems`, and what it would have shown is missing from the answer: with the services daemon
 * down the sessions still show, and with /proc unreadable `machine` is null.
 * The projects are the caller's, with processes and memory heaviest first; a project with nothing
 * running is not listed. Sessions with no project are the one entry whose projectId is null.
 *
 * History: one row per series per minute, kept 7 days (older rows are pruned). A series is a
 * session or a service of the project asked for; each minute's figures are the average over that
 * minute's readings (a reading where the series was not running counts as 0) and memoryPeakBytes is
 * the highest reading. `projectId` is a project id, or `none` for the caller's sessions with no
 * project. `from` and `to` are ISO times, `to` after `from`, at most 7 days apart (else 400); the
 * range is half open, [from, to). The answer is columnar: `times` are the starts of the buckets
 * (ms since the epoch), every other array is aligned with it, and a null is a bucket in which the
 * hub took no reading (it was down), never joined by a line; 0 is a reading of nothing running. A
 * bucket is one minute for a range of up to 48 hours, else 5 minutes (stepMs), a figure then the
 * average over the minutes of it that were read (memoryPeakBytes the highest).
 *
 * `machine` is the whole machine, `otherProjects` the caller's other projects' totals over the
 * same buckets (a project with no reading in the range is left out; projectId null, name null is
 * the sessions with no project), so one project's use reads against the rest.
 * A series keeps the title, agent and service it had when read, so history stays readable after
 * the session or service is gone; sessions are identified by `id` (the session id), services by
 * the id of their instance (as a string).
 */

export const RESOURCE_SAMPLE_INTERVAL_MS = 5000;
export const RESOURCE_HISTORY_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;
export const RESOURCE_HISTORY_MAX_RANGE_MS = RESOURCE_HISTORY_DAYS * DAY_MS;

// The bucket of a history range: a minute up to this long, else five minutes.
export const RESOURCE_MINUTE_RANGE_MS = 2 * DAY_MS;

/*
 * The machine now: its logical CPUs, how busy they were between the last two readings (0 to 1,
 * of all of them), and its memory in use (total minus what the kernel counts as available) against
 * its total, in bytes.
 */
export const MachineLiveSchema = v.object({
  cores: v.number(),
  cpuFraction: v.number(),
  memoryUsedBytes: v.number(),
  memoryTotalBytes: v.number(),
});

/*
 * One session with a run going: its title (null before it has one) and agent (null with none), the
 * processes of its tree and their CPU and memory, and the heaviest tool process of it (the most
 * memory among the processes that are not the sandbox, the relay or the Claude CLI themselves):
 * its command line cut to 120 characters, with its memory. Null when it runs no tool.
 */
export const SessionLiveSchema = v.object({
  sessionId: v.string(),
  title: v.nullable(v.string()),
  agent: v.nullable(v.object({ id: v.number(), name: v.string() })),
  processes: v.number(),
  cpuCores: v.number(),
  memoryBytes: v.number(),
  heaviest: v.nullable(v.object({ command: v.string(), memoryBytes: v.number() })),
});

/*
 * One service container: its service (postgres, dragonfly, mysql) and version, its CPU and memory
 * (memoryLimitBytes is the container's limit), and its processes (pids).
 */
export const ServiceLiveSchema = v.object({
  instanceId: v.number(),
  service: v.string(),
  version: v.string(),
  cpuCores: v.number(),
  memoryBytes: v.number(),
  memoryLimitBytes: v.number(),
  pids: v.number(),
});

/*
 * One project's totals (its sessions plus its services): cpuCores, memoryBytes and pids (a
 * session's processes plus a service's), with its sessions and services, heaviest memory first.
 */
export const ProjectLiveSchema = v.object({
  projectId: v.nullable(v.number()),
  projectName: v.nullable(v.string()),
  cpuCores: v.number(),
  memoryBytes: v.number(),
  pids: v.number(),
  sessions: v.array(SessionLiveSchema),
  services: v.array(ServiceLiveSchema),
});

export const resourceProblemSources = ['sessions', 'services', 'machine'] as const;

export type ResourceProblemSource = (typeof resourceProblemSources)[number];

// A source that could not be read in the latest reading, and why, in words to show.
export const ResourceProblemSchema = v.object({
  source: v.picklist(resourceProblemSources),
  message: v.string(),
});

/*
 * The live answer: `hub` is everything the caller's projects run (the sum of `projects`), and
 * `sessions` and `services` count them.
 */
export const ResourceUsageLiveSchema = v.object({
  sampledAt: v.nullable(v.string()),
  intervalMs: v.number(),
  machine: v.nullable(MachineLiveSchema),
  hub: v.object({
    cpuCores: v.number(),
    memoryBytes: v.number(),
    pids: v.number(),
    sessions: v.number(),
    services: v.number(),
  }),
  projects: v.array(ProjectLiveSchema),
  problems: v.array(ResourceProblemSchema),
});

export type MachineLive = v.InferOutput<typeof MachineLiveSchema>;
export type SessionLive = v.InferOutput<typeof SessionLiveSchema>;
export type ServiceLive = v.InferOutput<typeof ServiceLiveSchema>;
export type ProjectLive = v.InferOutput<typeof ProjectLiveSchema>;
export type ResourceProblem = v.InferOutput<typeof ResourceProblemSchema>;
export type ResourceUsageLive = v.InferOutput<typeof ResourceUsageLiveSchema>;

const NULLABLE_NUMBERS = v.array(v.nullable(v.number()));

/*
 * A history query. `projectId`: a project id, or none. `from` and `to`: ISO times. A bad value, a
 * `to` that is not after `from`, or a range over 7 days is a 400 that names the field.
 */
export const ResourceHistoryQuerySchema = v.pipe(
  v.object({
    projectId: v.union([
      v.literal('none'),
      v.pipe(
        v.string(),
        v.regex(POSITIVE_INTEGER_PATTERN, 'Must be a project id or none'),
        v.transform(Number),
        v.safeInteger('Must be a project id or none'),
      ),
    ]),
    from: v.pipe(v.string(), v.isoTimestamp('An ISO time, such as 2026-11-30T00:00:00Z')),
    to: v.pipe(v.string(), v.isoTimestamp('An ISO time, such as 2026-11-30T00:00:00Z')),
  }),
  v.forward(
    v.check(({ from, to }) => Date.parse(to) > Date.parse(from), 'Must be after from'),
    ['to'],
  ),
  v.forward(
    v.check(
      ({ from, to }) => Date.parse(to) - Date.parse(from) <= RESOURCE_HISTORY_MAX_RANGE_MS,
      `Must be at most ${RESOURCE_HISTORY_DAYS} days after from`,
    ),
    ['to'],
  ),
);

export type ResourceHistoryQuery = v.InferOutput<typeof ResourceHistoryQuerySchema>;

/*
 * One series of a project's history: a session (title and agent as they were; service and version
 * null) or a service (service and version; title and agentName null).
 */
export const ResourceSeriesSchema = v.object({
  kind: v.picklist(['session', 'service']),
  id: v.string(),
  title: v.nullable(v.string()),
  agentName: v.nullable(v.string()),
  service: v.nullable(v.string()),
  version: v.nullable(v.string()),
  cpuCores: NULLABLE_NUMBERS,
  memoryBytes: NULLABLE_NUMBERS,
  memoryPeakBytes: NULLABLE_NUMBERS,
});

export const ResourceHistorySchema = v.object({
  from: v.string(),
  to: v.string(),
  stepMs: v.number(),
  times: v.array(v.number()),
  // cores and memoryTotalBytes: the latest reading's in the range, null with no reading in it
  machine: v.object({
    cores: v.nullable(v.number()),
    memoryTotalBytes: v.nullable(v.number()),
    cpuCores: NULLABLE_NUMBERS,
    memoryUsedBytes: NULLABLE_NUMBERS,
  }),
  series: v.array(ResourceSeriesSchema),
  otherProjects: v.array(
    v.object({
      projectId: v.nullable(v.number()),
      projectName: v.nullable(v.string()),
      cpuCores: NULLABLE_NUMBERS,
      memoryBytes: NULLABLE_NUMBERS,
    }),
  ),
});

export type ResourceSeries = v.InferOutput<typeof ResourceSeriesSchema>;
export type ResourceHistory = v.InferOutput<typeof ResourceHistorySchema>;

export const ResourceWatchSchema = v.object({ type: v.literal('resourceWatch') });
export const ResourceUnwatchSchema = v.object({ type: v.literal('resourceUnwatch') });

const ResourceWatchingMessageSchema = v.object({ type: v.literal('resourceWatching') });

export type ResourceWatchingMessage = v.InferOutput<typeof ResourceWatchingMessageSchema>;

export const ResourceUsageMessageSchema = v.object({
  type: v.literal('rowUpdated'),
  kind: v.literal('resourceUsage'),
  row: ResourceUsageLiveSchema,
  minuteClosed: v.boolean(),
});

export type ResourceUsageMessage = v.InferOutput<typeof ResourceUsageMessageSchema>;
