import { plural } from '@/lib/words';
import type {
  MachineLive,
  ProjectLive,
  ResourceUsageLive,
  SessionLive,
} from '@shared/validation/ResourceUsage';

import type { SortCell, SortState } from '@/lib/sort';
import { sortByCell } from '@/lib/sort';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

export const FOLD_BELOW_BYTES = GIB;

export const MEMORY_WARN_FRACTION = 0.8;

export const formatMemory = (bytes: number): string => {
  if (bytes >= GIB) {
    return `${(bytes / GIB).toFixed(1)} GB`;
  }
  if (bytes >= MIB) {
    return `${Math.round(bytes / MIB)} MB`;
  }
  return bytes > 0 ? '<1 MB' : '0 MB';
};

export const memoryFigure = (bytes: number): { readonly figure: string; readonly unit: string } => {
  const [figure = '0', unit = 'MB'] = formatMemory(bytes).split(' ');
  return { figure, unit };
};

export const formatAgainstLimit = (usedBytes: number, limitBytes: number): string => {
  if (limitBytes >= GIB) {
    const limit = limitBytes / GIB;
    return `${(usedBytes / GIB).toFixed(1)} / ${Number.isInteger(limit) ? limit : limit.toFixed(1)} GB`;
  }
  return `${Math.round(usedBytes / MIB)} / ${Math.round(limitBytes / MIB)} MB`;
};

export const formatShare = (fraction: number): string => {
  const percent = fraction * 100;
  if (percent > 0 && percent < 0.5) {
    return '<1%';
  }
  return `${Math.round(percent)}%`;
};

export const formatCoresShort = (cores: number): string => `${cores.toFixed(1)}c`;

export const formatCores = (cores: number, machine: MachineLive | null): string =>
  machine === null ? `${cores.toFixed(1)} cores` : `${cores.toFixed(1)} of ${machine.cores} cores`;

export const cpuShare = (cores: number, machine: MachineLive | null): number | null =>
  machine === null || machine.cores <= 0 ? null : cores / machine.cores;

export const memoryShare = (bytes: number, machine: MachineLive | null): number | null =>
  machine === null || machine.memoryTotalBytes <= 0 ? null : bytes / machine.memoryTotalBytes;

export const machineMemoryHot = (machine: MachineLive): boolean =>
  machine.memoryTotalBytes > 0 &&
  machine.memoryUsedBytes / machine.memoryTotalBytes >= MEMORY_WARN_FRACTION;

export const serviceHot = (memoryBytes: number, limitBytes: number): boolean =>
  limitBytes > 0 && memoryBytes / limitBytes >= MEMORY_WARN_FRACTION;

const serviceNames: Readonly<Record<string, string>> = {
  postgres: 'Postgres',
  dragonfly: 'Dragonfly',
  mysql: 'MySQL',
};

export const serviceName = (service: string): string => serviceNames[service] ?? service;

export const projectName = (project: ProjectLive): string =>
  project.projectName ??
  (project.projectId === null ? 'No project' : `Project ${project.projectId}`);

export const sessionName = (session: SessionLive): string => session.title ?? 'Untitled session';

export const sessionDetail = (session: SessionLive): string => {
  const processes = `${session.processes} process${session.processes === 1 ? '' : 'es'}`;
  return session.heaviest === null ? processes : `${session.heaviest.command} · ${processes}`;
};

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

export const defaultProjectSort: SortState = { key: 'memory', direction: 'desc' };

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

export interface SessionGroups {
  readonly shown: ReadonlyArray<SessionLive>;
  readonly folded: ReadonlyArray<SessionLive>;
}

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

export const foldedTotals = (
  sessions: ReadonlyArray<SessionLive>,
): { readonly cpuCores: number; readonly memoryBytes: number; readonly processes: number } => ({
  cpuCores: sessions.reduce((sum, session) => sum + session.cpuCores, 0),
  memoryBytes: sessions.reduce((sum, session) => sum + session.memoryBytes, 0),
  processes: sessions.reduce((sum, session) => sum + session.processes, 0),
});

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
  return `in ${plural(places, 'project')} · ${processes} processes`;
};

export const nothingRunning = (live: ResourceUsageLive): boolean => live.projects.length === 0;

export const problemSubject = (live: ResourceUsageLive): string => {
  const names: Readonly<Record<string, string>> = {
    sessions: 'the sessions’ figures',
    services: 'the services’ figures',
    machine: 'the machine’s totals',
  };
  const seen = [...new Set(live.problems.map((problem) => problem.source))];
  return seen.map((source) => names[source] ?? source).join(' and ');
};
