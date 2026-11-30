import type {
  MachineLive,
  ProjectLive,
  ResourceUsageLive,
  SessionLive,
} from '@shared/validation/ResourceUsage';

import type { SortCell, SortState } from '@/lib/sort';
import { sortByCell } from '@/lib/sort';

/*
 * The Machine tab's live figures (the approved frame of card #1473): how bytes, cores and shares read, and what the live answer
 * (shared/validation/ResourceUsage.ts) turns into for the tiles and the project table. CPU arrives
 * in cores and a share of the machine is cores over machine.cores; with no machine reading there is
 * no share, and nothing here makes one up.
 */

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** Sessions under this much memory fold into one "N more" row inside an open project. */
export const FOLD_BELOW_BYTES = GIB;

/** The share (0 to 1) at which a memory figure turns amber, as the page's meters do. */
export const MEMORY_WARN_FRACTION = 0.8;

/** "22.4 GB", "512 MB" or "<1 MB": a size in the units `docker stats` reads in (1 GB is 1024 MB). */
export const formatMemory = (bytes: number): string => {
  if (bytes >= GIB) {
    return `${(bytes / GIB).toFixed(1)} GB`;
  }
  if (bytes >= MIB) {
    return `${Math.round(bytes / MIB)} MB`;
  }
  return bytes > 0 ? '<1 MB' : '0 MB';
};

/** A size as a big figure and its small unit, for a tile: "48.9" and "GB". */
export const memoryFigure = (bytes: number): { readonly figure: string; readonly unit: string } => {
  const [figure = '0', unit = 'MB'] = formatMemory(bytes).split(' ');
  return { figure, unit };
};

/** "3.6 / 4 GB": what a container uses against its limit, both in the limit's unit. */
export const formatAgainstLimit = (usedBytes: number, limitBytes: number): string => {
  if (limitBytes >= GIB) {
    const limit = limitBytes / GIB;
    return `${(usedBytes / GIB).toFixed(1)} / ${Number.isInteger(limit) ? limit : limit.toFixed(1)} GB`;
  }
  return `${Math.round(usedBytes / MIB)} / ${Math.round(limitBytes / MIB)} MB`;
};

/** "38%", "<1%" for a share too small to round to a whole percent, "0%" for none. */
export const formatShare = (fraction: number): string => {
  const percent = fraction * 100;
  if (percent > 0 && percent < 0.5) {
    return '<1%';
  }
  return `${Math.round(percent)}%`;
};

/** "6.1c": cores busy, to a tenth. */
export const formatCoresShort = (cores: number): string => `${cores.toFixed(1)}c`;

/** "11.4 of 16 cores", or "11.4 cores" when the machine's core count is not known. */
export const formatCores = (cores: number, machine: MachineLive | null): string =>
  machine === null ? `${cores.toFixed(1)} cores` : `${cores.toFixed(1)} of ${machine.cores} cores`;

/** A share of the machine's CPU (0 to 1+) for `cores`, or null with no machine reading. */
export const cpuShare = (cores: number, machine: MachineLive | null): number | null =>
  machine === null || machine.cores <= 0 ? null : cores / machine.cores;

/** A share of the machine's memory for `bytes`, or null with no machine reading. */
export const memoryShare = (bytes: number, machine: MachineLive | null): number | null =>
  machine === null || machine.memoryTotalBytes <= 0 ? null : bytes / machine.memoryTotalBytes;

/** Whether the machine's own memory use is at the amber line. */
export const machineMemoryHot = (machine: MachineLive): boolean =>
  machine.memoryTotalBytes > 0 &&
  machine.memoryUsedBytes / machine.memoryTotalBytes >= MEMORY_WARN_FRACTION;

/** Whether a container is at the amber line of its own limit. */
export const serviceHot = (memoryBytes: number, limitBytes: number): boolean =>
  limitBytes > 0 && memoryBytes / limitBytes >= MEMORY_WARN_FRACTION;

const serviceNames: Readonly<Record<string, string>> = {
  postgres: 'Postgres',
  dragonfly: 'Dragonfly',
  mysql: 'MySQL',
};

/** A service's name as the page writes it: "Postgres"; a service the page does not know keeps its own word. */
export const serviceName = (service: string): string => serviceNames[service] ?? service;

/** A project's name: its own, "No project" for the sessions with none. */
export const projectName = (project: ProjectLive): string =>
  project.projectName ??
  (project.projectId === null ? 'No project' : `Project ${project.projectId}`);

/** What a session is called: its title, or a word for one with no title yet. */
export const sessionName = (session: SessionLive): string => session.title ?? 'Untitled session';

/** The line under a session's name: "bun run test · 41 processes". */
export const sessionDetail = (session: SessionLive): string => {
  const processes = `${session.processes} process${session.processes === 1 ? '' : 'es'}`;
  return session.heaviest === null ? processes : `${session.heaviest.command} · ${processes}`;
};

/** One row of the projects table, with every figure it can be sorted by. */
export interface ProjectRow {
  readonly key: string;
  readonly project: ProjectLive;
  readonly name: string;
}

export const projectRows = (projects: ReadonlyArray<ProjectLive>): Array<ProjectRow> =>
  projects.map((project) => ({
    key: project.projectId === null ? 'none' : String(project.projectId),
    project,
    name: projectName(project),
  }));

export const projectColumns: Readonly<Record<string, SortCell<ProjectRow>>> = {
  project: { value: (row) => row.name, kind: 'text' },
  cpu: { value: (row) => row.project.cpuCores, kind: 'number' },
  memory: { value: (row) => row.project.memoryBytes, kind: 'number' },
  sessions: { value: (row) => row.project.sessions.length, kind: 'number' },
  services: { value: (row) => row.project.services.length, kind: 'number' },
  pids: { value: (row) => row.project.pids, kind: 'number' },
};

/** The order before the user picks one: memory, high to low, because memory is what runs out. */
export const defaultProjectSort: SortState = { key: 'memory', direction: 'desc' };

/** The rows in `sort`'s order; the project's name breaks ties so the order does not shuffle. O(n log n). */
export const sortedProjectRows = (
  rows: ReadonlyArray<ProjectRow>,
  sort: SortState,
): Array<ProjectRow> => {
  const column = projectColumns[sort.key];
  if (column === undefined) {
    throw new Error(`Unknown projects column: ${sort.key}`);
  }
  return sortByCell(
    rows,
    { ...column, tieBreak: (left, right) => left.name.localeCompare(right.name) },
    sort.direction,
  );
};

/** An open project's sessions: the ones drawn, and the small ones folded into one row. */
export interface SessionGroups {
  readonly shown: ReadonlyArray<SessionLive>;
  readonly folded: ReadonlyArray<SessionLive>;
}

/**
 * Sessions under 1 GB fold into one row, but only two or more of them: a "1 more session" row
 * would hide as much as it saves. The order is the server's (heaviest memory first).
 */
export const groupSessions = (sessions: ReadonlyArray<SessionLive>): SessionGroups => {
  const small = sessions.filter((session) => session.memoryBytes < FOLD_BELOW_BYTES);
  if (small.length < 2) {
    return { shown: sessions, folded: [] };
  }
  return {
    shown: sessions.filter((session) => session.memoryBytes >= FOLD_BELOW_BYTES),
    folded: small,
  };
};

/** The sums of a folded row. */
export const foldedTotals = (
  sessions: ReadonlyArray<SessionLive>,
): { readonly cpuCores: number; readonly memoryBytes: number; readonly processes: number } => ({
  cpuCores: sessions.reduce((sum, session) => sum + session.cpuCores, 0),
  memoryBytes: sessions.reduce((sum, session) => sum + session.memoryBytes, 0),
  processes: sessions.reduce((sum, session) => sum + session.processes, 0),
});

/** "5 Postgres · 2 Dragonfly": the running services by kind, most first; "None running" with none. */
export const serviceBreakdown = (live: ResourceUsageLive): string => {
  const counts = new Map<string, number>();
  for (const project of live.projects) {
    for (const service of project.services) {
      counts.set(service.service, (counts.get(service.service) ?? 0) + 1);
    }
  }
  const parts = [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([service, count]) => `${count} ${serviceName(service)}`);
  return parts.length === 0 ? 'None running' : parts.join(' · ');
};

/** "in 4 projects · 312 processes": where the sessions are. */
export const sessionBreakdown = (live: ResourceUsageLive): string => {
  const withSessions = live.projects.filter((project) => project.sessions.length > 0);
  const processes = withSessions.reduce(
    (sum, project) =>
      sum + project.sessions.reduce((inner, session) => inner + session.processes, 0),
    0,
  );
  if (withSessions.length === 0) {
    return 'None running';
  }
  const places = withSessions.length;
  return `in ${places} project${places === 1 ? '' : 's'} · ${processes} processes`;
};

/** Whether anything at all is running: no project is listed when nothing is. */
export const nothingRunning = (live: ResourceUsageLive): boolean => live.projects.length === 0;

/**
 * The words naming what could not be read: "the services' figures", "the sessions' figures and the
 * machine's totals". Each source once, in the order the server listed them.
 */
export const problemSubject = (live: ResourceUsageLive): string => {
  const names: Readonly<Record<string, string>> = {
    sessions: 'the sessions’ figures',
    services: 'the services’ figures',
    machine: 'the machine’s totals',
  };
  const seen = [...new Set(live.problems.map((problem) => problem.source))];
  return seen.map((source) => names[source] ?? source).join(' and ');
};
