import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import {
  RESOURCE_HISTORY_DAYS,
  RESOURCE_MINUTE_RANGE_MS,
} from '../../../shared/validation/ResourceUsage';
import type {
  ResourceHistory,
  ResourceHistoryQuery,
  ResourceSeries,
} from '../../../shared/validation/ResourceUsage';
import { LibraryError } from '../library/errors';
import { MINUTE_MS } from './minuteAggregator';
import type { HistoryRow } from './minuteAggregator';

/*
 * The history table (resourceSamples, migration 140): writing the minutes the aggregator closes,
 * pruning what is older than 7 days, and reading one project's history for the endpoint. Every
 * statement binds its values.
 */

// Each column with the type its bind is cast to: the rows are a VALUES list the INSERT selects
// from, where a null bind has no type to infer from.
const COLUMN_TYPES = {
  minute: 'timestamptz',
  scope: 'text',
  subjectId: 'text',
  userId: 'bigint',
  projectId: 'bigint',
  title: 'text',
  agentName: 'text',
  service: 'text',
  version: 'text',
  cpuCores: 'float8',
  memoryBytes: 'bigint',
  memoryPeakBytes: 'bigint',
  capacityCores: 'integer',
  capacityMemoryBytes: 'bigint',
  samples: 'integer',
} as const;
const COLUMNS = Object.keys(COLUMN_TYPES) as Array<keyof typeof COLUMN_TYPES>;

// A figure of two rows of one minute (a restart inside it) as the average over both rows'
// readings; a null on one side takes the other's.
const mergedAverage = (column: string): string =>
  `CASE WHEN "resourceSamples"."${column}" IS NULL THEN EXCLUDED."${column}"
        WHEN EXCLUDED."${column}" IS NULL THEN "resourceSamples"."${column}"
        ELSE ("resourceSamples"."${column}" * "resourceSamples"."samples"
              + EXCLUDED."${column}" * EXCLUDED."samples")
             / ("resourceSamples"."samples" + EXCLUDED."samples") END`;

const mergedPeak = (column: string): string =>
  `CASE WHEN "resourceSamples"."${column}" IS NULL THEN EXCLUDED."${column}"
        WHEN EXCLUDED."${column}" IS NULL THEN "resourceSamples"."${column}"
        ELSE GREATEST("resourceSamples"."${column}", EXCLUDED."${column}") END`;

/*
 * Writes the rows in one statement. A row for a minute that already has one (the hub restarted
 * inside the minute) is merged into it: figures averaged over both rows' readings, the peak the
 * higher, the readings added. A row whose user or project was deleted since it was read is left
 * out by the statement itself (its history would be cascaded away with it anyway), so one deleted
 * project cannot fail the foreign key for every other row of the minute. O(r) rows, one round trip.
 */
export const saveRows = async (rows: ReadonlyArray<HistoryRow>): Promise<void> => {
  if (rows.length === 0) return;
  const bind: Array<unknown> = [];
  const tuples = rows.map((row) => {
    const placeholders = COLUMNS.map((column) => {
      bind.push(row[column]);
      return `$${bind.length}::${COLUMN_TYPES[column]}`;
    });
    return `(${placeholders.join(', ')})`;
  });
  await sequelize.query(
    `INSERT INTO "resourceSamples" (${COLUMNS.map((column) => `"${column}"`).join(', ')})
     SELECT incoming.* FROM (VALUES ${tuples.join(', ')})
       AS incoming (${COLUMNS.map((column) => `"${column}"`).join(', ')})
      WHERE (incoming."userId" IS NULL
             OR EXISTS (SELECT 1 FROM "users" WHERE "users"."id" = incoming."userId"))
        AND (incoming."projectId" IS NULL
             OR EXISTS (SELECT 1 FROM "projects" WHERE "projects"."id" = incoming."projectId"))
     ON CONFLICT ("minute", "scope", "subjectId") DO UPDATE SET
       "title" = EXCLUDED."title",
       "agentName" = EXCLUDED."agentName",
       "cpuCores" = ${mergedAverage('cpuCores')},
       "memoryBytes" = round(${mergedAverage('memoryBytes')}),
       "memoryPeakBytes" = ${mergedPeak('memoryPeakBytes')},
       "capacityCores" = COALESCE(EXCLUDED."capacityCores", "resourceSamples"."capacityCores"),
       "capacityMemoryBytes" = COALESCE(EXCLUDED."capacityMemoryBytes", "resourceSamples"."capacityMemoryBytes"),
       "samples" = "resourceSamples"."samples" + EXCLUDED."samples"`,
    { bind },
  );
};

// Deletes the rows older than the 7 days kept, relative to `now`, and returns how many. A range
// scan of the key's leading column.
export const pruneRows = async (now: Date): Promise<number> => {
  const cutoff = new Date(now.getTime() - RESOURCE_HISTORY_DAYS * 24 * 60 * 60 * 1000);
  const [, deleted] = (await sequelize.query(`DELETE FROM "resourceSamples" WHERE "minute" < $1`, {
    bind: [cutoff],
  })) as [unknown, { rowCount?: number }];
  return deleted.rowCount ?? 0;
};

interface SeriesRow {
  bucket: number;
  scope: 'session' | 'service';
  subjectId: string;
  title: string | null;
  agentName: string | null;
  service: string | null;
  version: string | null;
  cpu: number;
  memory: number;
  peak: number;
}

interface MachineRow {
  bucket: number;
  // sums over the bucket's minutes that could read /proc; figures is how many
  cpu: number | null;
  memory: number | null;
  figures: number;
  // how many minutes the bucket holds a machine row for: the minutes the hub took readings
  minutes: number;
  cores: number | null;
  total: number | null;
}

interface OtherRow {
  bucket: number;
  projectId: number | null;
  projectName: string | null;
  cpu: number;
  memory: number;
}

// The bucket's start in ms since the epoch: the minute's start rounded down to the step.
const BUCKET_SQL = `(floor(extract(epoch FROM "minute") * 1000 / $step::float8) * $step::float8)::float8`;

const nullableGrid = (length: number): Array<number | null> =>
  Array.from({ length }, (): number | null => null);

// The buckets a range is drawn in: their starts, and where each is in the answer's arrays.
interface Grid {
  stepMs: number;
  times: Array<number>;
  slotOf: Map<number, number>;
}

const gridOf = (fromMs: number, toMs: number): Grid => {
  const stepMs = toMs - fromMs <= RESOURCE_MINUTE_RANGE_MS ? MINUTE_MS : 5 * MINUTE_MS;
  const times: Array<number> = [];
  for (let at = Math.floor(fromMs / stepMs) * stepMs; at < toMs; at += stepMs) times.push(at);
  return { stepMs, times, slotOf: new Map(times.map((at, index) => [at, index])) };
};

const loadRows = async (
  userId: number,
  projectId: number | 'none',
  grid: Grid,
): Promise<{ series: Array<SeriesRow>; machine: Array<MachineRow>; others: Array<OtherRow> }> => {
  const ofProject =
    projectId === 'none' ? `"userId" = $user AND "projectId" IS NULL` : `"projectId" = $project`;
  const bind = {
    step: grid.stepMs,
    from: new Date(grid.times[0] ?? 0),
    to: new Date((grid.times.at(-1) ?? 0) + grid.stepMs),
    user: userId,
    project: projectId === 'none' ? null : projectId,
  };
  const inRange = `"minute" >= $from AND "minute" < $to`;
  const [series, machine, others] = await Promise.all([
    sequelize.query<SeriesRow>(
      `SELECT ${BUCKET_SQL} AS "bucket", "scope", "subjectId",
              (array_agg("title" ORDER BY "minute" DESC))[1] AS "title",
              (array_agg("agentName" ORDER BY "minute" DESC))[1] AS "agentName",
              (array_agg("service" ORDER BY "minute" DESC))[1] AS "service",
              (array_agg("version" ORDER BY "minute" DESC))[1] AS "version",
              sum("cpuCores")::float8 AS "cpu", sum("memoryBytes")::float8 AS "memory",
              max("memoryPeakBytes")::float8 AS "peak"
         FROM "resourceSamples"
        WHERE "scope" <> 'machine' AND ${ofProject} AND ${inRange}
        GROUP BY 1, "scope", "subjectId"`,
      { bind, type: QueryTypes.SELECT },
    ),
    sequelize.query<MachineRow>(
      `SELECT ${BUCKET_SQL} AS "bucket", sum("cpuCores")::float8 AS "cpu",
              sum("memoryBytes")::float8 AS "memory", count("cpuCores")::int AS "figures",
              count(*)::int AS "minutes",
              (array_agg("capacityCores" ORDER BY "minute" DESC)
                 FILTER (WHERE "capacityCores" IS NOT NULL))[1] AS "cores",
              (array_agg("capacityMemoryBytes" ORDER BY "minute" DESC)
                 FILTER (WHERE "capacityMemoryBytes" IS NOT NULL))[1]::float8 AS "total"
         FROM "resourceSamples"
        WHERE "scope" = 'machine' AND ${inRange}
        GROUP BY 1`,
      { bind, type: QueryTypes.SELECT },
    ),
    sequelize.query<OtherRow>(
      `SELECT ${BUCKET_SQL} AS "bucket", r."projectId",
              p."name" AS "projectName", sum(r."cpuCores")::float8 AS "cpu",
              sum(r."memoryBytes")::float8 AS "memory"
         FROM "resourceSamples" r
         LEFT JOIN "projects" p ON p."id" = r."projectId"
        WHERE r."scope" <> 'machine' AND r."userId" = $user
          AND r."projectId" IS DISTINCT FROM $project::bigint
          AND r."minute" >= $from AND r."minute" < $to
        GROUP BY 1, r."projectId", p."name"`,
      { bind, type: QueryTypes.SELECT },
    ),
  ]);
  return { series, machine, others };
};

// The machine's arrays, and how many minutes were read in each bucket (0: the hub took no readings,
// a gap). The latest capacity in the range is the answer's.
const machineGrid = (
  rows: Array<MachineRow>,
  grid: Grid,
): { machine: ResourceHistory['machine']; minutesIn: Array<number> } => {
  const minutesIn = grid.times.map((): number => 0);
  const machine: ResourceHistory['machine'] = {
    cores: null,
    memoryTotalBytes: null,
    cpuCores: nullableGrid(grid.times.length),
    memoryUsedBytes: nullableGrid(grid.times.length),
  };
  for (const row of rows.toSorted((a, b) => a.bucket - b.bucket)) {
    const slot = grid.slotOf.get(row.bucket);
    if (slot === undefined) continue;
    minutesIn[slot] = row.minutes;
    if (row.figures > 0) {
      machine.cpuCores[slot] = (row.cpu ?? 0) / row.figures;
      machine.memoryUsedBytes[slot] = (row.memory ?? 0) / row.figures;
    }
    machine.cores = row.cores ?? machine.cores;
    machine.memoryTotalBytes = row.total ?? machine.memoryTotalBytes;
  }
  return { machine, minutesIn };
};

// The project's series, heaviest peak first. A series is 0 in a bucket the hub read and it has no
// row in, and null in a bucket nothing was read.
const seriesGrid = (
  rows: Array<SeriesRow>,
  grid: Grid,
  minutesIn: Array<number>,
): Array<ResourceSeries> => {
  const zeroed = (): Array<number | null> => minutesIn.map((minutes) => (minutes > 0 ? 0 : null));
  const byKey = new Map<string, ResourceSeries>();
  // oldest bucket first, so the latest naming wins
  for (const row of rows.toSorted((a, b) => a.bucket - b.bucket)) {
    const slot = grid.slotOf.get(row.bucket);
    const minutes = slot === undefined ? 0 : (minutesIn[slot] ?? 0);
    if (slot === undefined || minutes === 0) continue;
    const key = `${row.scope}:${row.subjectId}`;
    const series: ResourceSeries = byKey.get(key) ?? {
      kind: row.scope,
      id: row.subjectId,
      title: row.title,
      agentName: row.agentName,
      service: row.service,
      version: row.version,
      cpuCores: zeroed(),
      memoryBytes: zeroed(),
      memoryPeakBytes: zeroed(),
    };
    series.title = row.title;
    series.agentName = row.agentName;
    series.cpuCores[slot] = row.cpu / minutes;
    series.memoryBytes[slot] = row.memory / minutes;
    series.memoryPeakBytes[slot] = row.peak;
    byKey.set(key, series);
  }
  const peakOf = (series: ResourceSeries): number =>
    Math.max(0, ...series.memoryPeakBytes.map((value) => value ?? 0));
  return [...byKey.values()].toSorted((a, b) => peakOf(b) - peakOf(a));
};

const othersGrid = (
  rows: Array<OtherRow>,
  grid: Grid,
  minutesIn: Array<number>,
): ResourceHistory['otherProjects'] => {
  const zeroed = (): Array<number | null> => minutesIn.map((minutes) => (minutes > 0 ? 0 : null));
  const byProject = new Map<number | null, ResourceHistory['otherProjects'][number]>();
  for (const row of rows) {
    const slot = grid.slotOf.get(row.bucket);
    const minutes = slot === undefined ? 0 : (minutesIn[slot] ?? 0);
    if (slot === undefined || minutes === 0) continue;
    const other = byProject.get(row.projectId) ?? {
      projectId: row.projectId === null ? null : Number(row.projectId),
      projectName: row.projectName,
      cpuCores: zeroed(),
      memoryBytes: zeroed(),
    };
    other.cpuCores[slot] = row.cpu / minutes;
    other.memoryBytes[slot] = row.memory / minutes;
    byProject.set(row.projectId, other);
  }
  return [...byProject.values()];
};

/*
 * One project's history, for the caller: `projectId` is a project of the caller's, or 'none' for the
 * caller's sessions with no project. A project that is not the caller's (or does not exist) is a
 * LibraryError notFound, a 404. Three queries over the range's rows (about 22 series x 1440 minutes
 * a day), summed into buckets in the database and laid onto the grid here, where a figure is the sum
 * over the minutes the hub took readings in divided by their number. O(b x s) time and memory, b
 * buckets, s series.
 */
export const readHistory = async (
  userId: number,
  query: ResourceHistoryQuery,
): Promise<ResourceHistory> => {
  if (query.projectId !== 'none') {
    const owned = await sequelize.query(
      `SELECT 1 FROM "projects" WHERE "id" = $project AND "userId" = $user`,
      { bind: { project: query.projectId, user: userId }, type: QueryTypes.SELECT },
    );
    if (owned.length === 0) throw new LibraryError('No such project', 'notFound');
  }
  const grid = gridOf(Date.parse(query.from), Date.parse(query.to));
  const rows = await loadRows(userId, query.projectId, grid);
  const { machine, minutesIn } = machineGrid(rows.machine, grid);
  return {
    from: query.from,
    to: query.to,
    stepMs: grid.stepMs,
    times: grid.times,
    machine,
    series: seriesGrid(rows.series, grid, minutesIn),
    otherProjects: othersGrid(rows.others, grid, minutesIn),
  };
};
