import type { MachineLive, ServiceLive, SessionLive } from '@shared/validation/ResourceUsage';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Icon } from '@/components/ui/Icon';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { clamp } from '@/lib/clamp';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';

import type { ProjectRow } from '../logic/machine';
import {
  cpuShare,
  defaultProjectSort,
  foldedTotals,
  formatAgainstLimit,
  formatCoresShort,
  formatMemory,
  formatShare,
  groupSessions,
  memoryShare,
  serviceHot,
  serviceName,
  sessionDetail,
  sessionName,
  sortedProjectRows,
} from '../logic/machine';

/*
 * The "By project" table of the Machine tab (the approved frame of card #1473): one row per project,
 * its CPU (share of the machine and cores) and memory each with a bar, and its sessions, services
 * and processes. A row opens in place into its sessions (name, agent, the heaviest tool process;
 * the small ones folded into one row) and its services (memory against the container's limit,
 * amber from 80%). Sorted by memory, high to low, until a column header is clicked. On a phone the
 * rows are cards that open the same way.
 */

const columns = 'grid-cols-[24px_minmax(180px,1.6fr)_1.3fr_1.5fr_70px_70px_70px]';
const rowBase = cx('grid items-center gap-2.5 border-b border-line px-3.5', columns);

const Bar = ({
  percent,
  warn = false,
}: {
  readonly percent: number;
  readonly warn?: boolean;
}): ReactElement => (
  <span aria-hidden="true" className="block h-1 overflow-hidden rounded-chip bg-surface-3">
    <i
      className={cx('block h-full', warn ? 'bg-warn' : 'bg-acc')}
      style={{ width: `${clamp(percent, 0, 100)}%` }}
    />
  </span>
);

/** A figure and its bar: "38% 6.1c" over a share of the machine; with no machine reading, the cores alone. */
const CpuFigure = ({
  cores,
  machine,
}: {
  readonly cores: number;
  readonly machine: MachineLive | null;
}): ReactElement => {
  const share = cpuShare(cores, machine);
  return (
    <span className="grid grid-cols-[96px_1fr] items-center gap-2 font-mono text-label">
      <span>
        {share === null ? null : formatShare(share)}{' '}
        <span className="text-micro text-dim">{formatCoresShort(cores)}</span>
      </span>
      {share === null ? <span /> : <Bar percent={share * 100} />}
    </span>
  );
};

/** What a row uses of memory: "22.4 GB" over a share of the machine's, or "3.6 / 4 GB" over its limit. */
const MemoryFigure = ({
  bytes,
  limitBytes,
  machine,
}: {
  readonly bytes: number;
  readonly limitBytes?: number;
  readonly machine: MachineLive | null;
}): ReactElement => {
  if (limitBytes !== undefined) {
    const hot = serviceHot(bytes, limitBytes);
    return (
      <span className="grid grid-cols-[96px_1fr] items-center gap-2 font-mono text-label">
        <span className={cx(hot && 'text-warn')}>
          {hot ? <Icon name="warn" size={12} className="mr-1 inline align-[-2px]" /> : null}
          {formatAgainstLimit(bytes, limitBytes)}
        </span>
        <Bar percent={limitBytes > 0 ? (bytes / limitBytes) * 100 : 0} warn={hot} />
      </span>
    );
  }
  const share = memoryShare(bytes, machine);
  return (
    <span className="grid grid-cols-[96px_1fr] items-center gap-2 font-mono text-label">
      <span>{formatMemory(bytes)}</span>
      {share === null ? <span /> : <Bar percent={share * 100} />}
    </span>
  );
};

const Count = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span role="cell" className="text-right font-mono text-label tabular-nums">
    {children}
  </span>
);

const subRow = cx(rowBase, 'min-h-row bg-surface py-1 text-label');

const SessionRow = ({
  session,
  machine,
}: {
  readonly session: SessionLive;
  readonly machine: MachineLive | null;
}): ReactElement => (
  <div role="row" className={subRow}>
    <span role="presentation" />
    <span role="cell" className="min-w-0 pl-4">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 [overflow-wrap:anywhere]">{sessionName(session)}</span>
        {session.agent === null ? null : (
          <Badge tone="accent" size="sm">
            {session.agent.name}
          </Badge>
        )}
      </span>
      <span className="mt-0.5 block font-mono text-meta [overflow-wrap:anywhere] text-dim">
        {sessionDetail(session)}
      </span>
    </span>
    <span role="cell">
      <CpuFigure cores={session.cpuCores} machine={machine} />
    </span>
    <span role="cell">
      <MemoryFigure bytes={session.memoryBytes} machine={machine} />
    </span>
    <span role="presentation" />
    <span role="presentation" />
    <Count>{session.processes}</Count>
  </div>
);

const ServiceRow = ({
  service,
  machine,
}: {
  readonly service: ServiceLive;
  readonly machine: MachineLive | null;
}): ReactElement => (
  <div role="row" className={subRow}>
    <span role="presentation" />
    <span role="cell" className="pl-4">
      {serviceName(service.service)}{' '}
      <span className="text-meta text-dim">
        {service.version} · instance {service.instanceId}
      </span>
    </span>
    <span role="cell">
      <CpuFigure cores={service.cpuCores} machine={machine} />
    </span>
    <span role="cell">
      <MemoryFigure
        bytes={service.memoryBytes}
        limitBytes={service.memoryLimitBytes}
        machine={machine}
      />
    </span>
    <span role="presentation" />
    <span role="presentation" />
    <Count>{service.pids}</Count>
  </div>
);

/** The one row the sessions under 1 GB fold into, with their sums and a link that shows them. */
const FoldedRow = ({
  sessions,
  machine,
  onShow,
}: {
  readonly sessions: ReadonlyArray<SessionLive>;
  readonly machine: MachineLive | null;
  readonly onShow: () => void;
}): ReactElement => {
  const totals = foldedTotals(sessions);
  return (
    <div role="row" className={subRow}>
      <span role="presentation" />
      <span role="cell" className="pl-4 text-dim">
        {sessions.length} more sessions, under 1 GB each{' '}
        <button
          type="button"
          onClick={onShow}
          className="cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-acc underline decoration-acc-dash underline-offset-[3px]"
        >
          Show
        </button>
      </span>
      <span role="cell">
        <CpuFigure cores={totals.cpuCores} machine={machine} />
      </span>
      <span role="cell">
        <MemoryFigure bytes={totals.memoryBytes} machine={machine} />
      </span>
      <span role="presentation" />
      <span role="presentation" />
      <Count>{totals.processes}</Count>
    </div>
  );
};

const GroupHead = ({ children }: { readonly children: string }): ReactElement => (
  <div role="row" className="border-b border-line bg-surface pt-2 pr-3.5 pb-1.5 pl-[52px]">
    <span role="rowheader" className="text-micro tracking-[0.04em] text-dim uppercase">
      {children}
    </span>
  </div>
);

/** The sessions and services of an open project. */
const ProjectDetails = ({
  row,
  machine,
  foldedShown,
  onShowFolded,
}: {
  readonly row: ProjectRow;
  readonly machine: MachineLive | null;
  readonly foldedShown: boolean;
  readonly onShowFolded: () => void;
}): ReactElement => {
  const { sessions, services } = row.project;
  const { shown, folded } = groupSessions(sessions);
  return (
    <>
      {sessions.length === 0 ? null : (
        <>
          <GroupHead>{`Sessions · ${sessions.length}`}</GroupHead>
          {shown.map((session) => (
            <SessionRow key={session.sessionId} session={session} machine={machine} />
          ))}
          {foldedShown
            ? folded.map((session) => (
                <SessionRow key={session.sessionId} session={session} machine={machine} />
              ))
            : null}
          {foldedShown || folded.length === 0 ? null : (
            <FoldedRow sessions={folded} machine={machine} onShow={onShowFolded} />
          )}
        </>
      )}
      {services.length === 0 ? null : (
        <>
          <GroupHead>{`Services · ${services.length}`}</GroupHead>
          {services.map((service) => (
            <ServiceRow key={service.instanceId} service={service} machine={machine} />
          ))}
        </>
      )}
    </>
  );
};

const headCell = 'text-meta font-normal text-dim';

const HeadRow = ({
  sort,
  onSortChange,
}: {
  readonly sort: SortState;
  readonly onSortChange: (next: SortState) => void;
}): ReactElement => (
  <div
    role="row"
    className={cx(
      'grid h-row-head items-center gap-2.5 border-b border-line bg-surface px-3.5 text-meta text-dim',
      columns,
    )}
  >
    <span role="presentation" />
    <SortableTableHeader
      label="Project"
      sortKey="project"
      kind="text"
      sort={sort}
      onSortChange={onSortChange}
      className={headCell}
    />
    <SortableTableHeader
      label="CPU · % of machine, cores"
      sortKey="cpu"
      kind="number"
      sort={sort}
      onSortChange={onSortChange}
      className={headCell}
    />
    <SortableTableHeader
      label="Memory · used / limit"
      sortKey="memory"
      kind="number"
      sort={sort}
      onSortChange={onSortChange}
      className={headCell}
    />
    <SortableTableHeader
      label="Sessions"
      sortKey="sessions"
      kind="number"
      sort={sort}
      onSortChange={onSortChange}
      align="end"
      className={headCell}
    />
    <SortableTableHeader
      label="Services"
      sortKey="services"
      kind="number"
      sort={sort}
      onSortChange={onSortChange}
      align="end"
      className={headCell}
    />
    <SortableTableHeader
      label="PIDs"
      sortKey="pids"
      kind="number"
      sort={sort}
      onSortChange={onSortChange}
      align="end"
      className={headCell}
    />
  </div>
);

const ProjectName = ({ row }: { readonly row: ProjectRow }): ReactElement =>
  row.project.projectId === null ? (
    <span className="text-dim">{row.name}</span>
  ) : (
    <b className="font-medium [overflow-wrap:anywhere]">{row.name}</b>
  );

const DesktopRow = ({
  row,
  open,
  onToggle,
  machine,
  foldedShown,
  onShowFolded,
}: {
  readonly row: ProjectRow;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly machine: MachineLive | null;
  readonly foldedShown: boolean;
  readonly onShowFolded: () => void;
}): ReactElement => (
  <>
    <div
      role="row"
      onClick={onToggle}
      className={cx(rowBase, 'min-h-row cursor-pointer text-ui hover:bg-hover', open && 'bg-hover')}
    >
      <span role="cell" className="text-dim">
        <button
          type="button"
          aria-expanded={open}
          aria-label={row.name}
          className="grid cursor-pointer place-items-center border-0 bg-transparent p-0 text-dim"
        >
          <Icon name="chevron" size={14} className={cx(open && 'rotate-90')} />
        </button>
      </span>
      <span role="cell" className="min-w-0">
        <ProjectName row={row} />
      </span>
      <span role="cell">
        <CpuFigure cores={row.project.cpuCores} machine={machine} />
      </span>
      <span role="cell">
        <MemoryFigure bytes={row.project.memoryBytes} machine={machine} />
      </span>
      <Count>{row.project.sessions.length}</Count>
      <Count>{row.project.services.length}</Count>
      <Count>{row.project.pids}</Count>
    </div>
    {open ? (
      <ProjectDetails
        row={row}
        machine={machine}
        foldedShown={foldedShown}
        onShowFolded={onShowFolded}
      />
    ) : null}
  </>
);

const PhoneCard = ({
  row,
  open,
  onToggle,
  machine,
}: {
  readonly row: ProjectRow;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly machine: MachineLive | null;
}): ReactElement => {
  const cpu = cpuShare(row.project.cpuCores, machine);
  const memory = memoryShare(row.project.memoryBytes, machine);
  const { sessions, services } = row.project;
  return (
    <li className="border-b border-line text-ui">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="block w-full cursor-pointer border-0 bg-transparent p-3 text-left font-[inherit] text-fg"
      >
        <span className="flex items-baseline justify-between gap-2">
          <ProjectName row={row} />
          <span className="font-mono text-label">{formatMemory(row.project.memoryBytes)}</span>
        </span>
        {memory === null ? null : (
          <span className="my-1.5 block">
            <Bar percent={memory * 100} />
          </span>
        )}
        <span className="mt-1 block text-small leading-normal text-dim">
          {`CPU ${cpu === null ? formatCoresShort(row.project.cpuCores) : formatShare(cpu)} · ${sessions.length} sessions · ${services.length} services · ${row.project.pids} PIDs`}
        </span>
      </button>
      {open ? (
        <ul className="m-0 list-none border-t border-line bg-surface p-0">
          {sessions.map((session) => (
            <li
              key={session.sessionId}
              className="grid gap-0.5 border-b border-line px-3 py-2 last:border-b-0"
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="[overflow-wrap:anywhere]">{sessionName(session)}</span>
                  {session.agent === null ? null : (
                    <Badge tone="accent" size="sm">
                      {session.agent.name}
                    </Badge>
                  )}
                </span>
                <span className="font-mono text-label">{formatMemory(session.memoryBytes)}</span>
              </span>
              <span className="font-mono text-meta [overflow-wrap:anywhere] text-dim">
                {sessionDetail(session)}
              </span>
            </li>
          ))}
          {services.map((service) => (
            <li
              key={service.instanceId}
              className="flex items-baseline justify-between gap-2 border-b border-line px-3 py-2 last:border-b-0"
            >
              <span>
                {serviceName(service.service)}{' '}
                <span className="text-meta text-dim">{service.version}</span>
              </span>
              <span
                className={cx(
                  'font-mono text-label',
                  serviceHot(service.memoryBytes, service.memoryLimitBytes) && 'text-warn',
                )}
              >
                {formatAgainstLimit(service.memoryBytes, service.memoryLimitBytes)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
};

export const MachineProjects = ({
  rows,
  machine,
  phone,
}: {
  readonly rows: ReadonlyArray<ProjectRow>;
  readonly machine: MachineLive | null;
  readonly phone: boolean;
}): ReactElement => {
  const [sort, setSort] = useState<SortState>(defaultProjectSort);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [foldedShown, setFoldedShown] = useState<ReadonlySet<string>>(new Set());
  const ordered = sortedProjectRows(rows, sort);
  const flip = (held: ReadonlySet<string>, key: string): Set<string> => {
    const next = new Set(held);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    return next;
  };
  return (
    <section aria-labelledby="machine-projects-heading">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-2.5 max-[700px]:px-3.5">
        <h2 id="machine-projects-heading" className="m-0 text-ui font-semibold">
          By project
        </h2>
        <span className="text-small text-dim">
          sorted by memory · click a column to sort, a row to open it
        </span>
      </div>
      {phone ? (
        <ul aria-label="Projects" className="m-0 list-none border-t border-line p-0">
          {ordered.map((row) => (
            <PhoneCard
              key={row.key}
              row={row}
              open={open.has(row.key)}
              onToggle={() => setOpen((held) => flip(held, row.key))}
              machine={machine}
            />
          ))}
        </ul>
      ) : (
        <div role="table" aria-label="Projects" className="overflow-x-auto border-t border-line">
          <div className="min-w-[760px]">
            <HeadRow sort={sort} onSortChange={setSort} />
            {ordered.map((row) => (
              <DesktopRow
                key={row.key}
                row={row}
                open={open.has(row.key)}
                onToggle={() => setOpen((held) => flip(held, row.key))}
                machine={machine}
                foldedShown={foldedShown.has(row.key)}
                onShowFolded={() => setFoldedShown((held) => flip(held, row.key))}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
