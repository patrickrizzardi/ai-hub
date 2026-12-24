import { RESOURCE_SAMPLE_INTERVAL_MS } from '@shared/validation/ResourceUsage';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Banner } from '@/components/ui/Banner';
import { Spinner } from '@/components/ui/Spinner';

import { readFailure } from '../api/queries';
import { useResourceLive } from '../api/machineQueries';
import type { ProjectRow } from '../logic/machine';
import { formatMemory, nothingRunning, problemSubject, projectRows } from '../logic/machine';
import { MachineHistory } from './MachineHistory';
import { MachineProjects } from './MachineProjects';
import { MachineTiles } from './MachineTiles';
import { LiveRegion } from './Notes';
import type { ViewProps } from './pageParts';

/*
 * The Machine tab (the approved frame of card #1473): what the hub's sessions, their tools and
 * tests, and the project services use of the machine now, by project, and a day of one-minute
 * history to see what was running when the machine ran short. The live read is `GET
 * /resource-usage` on open and after a reconnect, then each reading the hub pushes; the history is
 * one project's range (`GET /resource-usage/history`). The figures belong to the user and name no Claude account, so
 * the account and range switches of the other tabs are not here. A source the hub could not read
 * is a warning banner with Try again, and what it did read is still shown.
 */

const Loading = (): ReactElement => (
  <div className="grid gap-2.5 px-4 py-4">
    <div className="h-2.5 w-2/5 rounded-chip bg-surface-3" />
    <div className="h-7 w-3/5 rounded-chip bg-surface-3" />
    <div className="h-2.5 w-4/5 rounded-chip bg-surface-3" />
    <span className="flex items-center gap-2 text-small text-dim">
      <Spinner size={14} />
      Reading the machine…
    </span>
  </div>
);

export const MachineView = ({ timeZone, phone }: ViewProps): ReactElement => {
  const answer = useResourceLive();
  const live = answer.data;
  const rows = live === undefined ? [] : projectRows(live.projects);
  const first = rows.reduce<(typeof rows)[number] | undefined>(
    (heaviest, row) =>
      heaviest === undefined || row.project.memoryBytes > heaviest.project.memoryBytes
        ? row
        : heaviest,
    undefined,
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line px-4 py-2.5 max-[700px]:px-3.5">
        <Badge tone="ok" size="md">
          <i aria-hidden="true" className="h-[7px] w-[7px] rounded-round bg-ok" />
          {`Live · every ${RESOURCE_SAMPLE_INTERVAL_MS / 1000} s`}
        </Badge>
        {live?.machine === undefined || live.machine === null ? null : (
          <span className="text-small text-dim">
            {`Machine: ${live.machine.cores} cores, ${formatMemory(live.machine.memoryTotalBytes)}`}
          </span>
        )}
        <span className="text-small text-dim">Covers this machine, not a Claude account.</span>
      </div>
      <LiveRegion role="alert" className="px-4 pt-3 max-[700px]:px-3.5">
        {answer.error === null ? null : (
          <Banner tone="warn" role="none">
            <b>The hub’s figures could not be read.</b> {readFailure(answer.error)}{' '}
            <TryAgain onClick={() => void answer.refetch()} />
          </Banner>
        )}
        {live === undefined || live.problems.length === 0 ? null : (
          <Banner tone="warn" role="none">
            <b>{`The hub can’t read ${problemSubject(live)}.`}</b>{' '}
            {live.problems.map((problem) => problem.message).join(' ')} What it did read is still
            shown. <TryAgain onClick={() => void answer.refetch()} />
          </Banner>
        )}
      </LiveRegion>
      <LiveFigures answer={answer} rows={rows} phone={phone} />
      <MachineHistory heaviestProject={first?.key ?? null} timeZone={timeZone} phone={phone} />
    </>
  );
};

/** The tiles and the project table; the loading skeleton before the first reading, and nothing when the read failed. */
const LiveFigures = ({
  answer,
  rows,
  phone,
}: {
  readonly answer: ReturnType<typeof useResourceLive>;
  readonly rows: ReadonlyArray<ProjectRow>;
  readonly phone: boolean;
}): ReactElement | null => {
  const live = answer.data;
  if (live === undefined || live.sampledAt === null) {
    return answer.error === null ? <Loading /> : null;
  }
  return (
    <>
      <MachineTiles live={live} />
      {nothingRunning(live) ? (
        <div className="border-b border-line px-4 py-[18px] text-ui max-[700px]:px-3.5">
          <b className="font-semibold">Nothing is running.</b>
          <div className="mt-1 text-label text-dim">
            Sessions and services show here while they run. History below still covers the last 7
            days.
          </div>
        </div>
      ) : (
        <MachineProjects rows={rows} machine={live.machine} phone={phone} />
      )}
    </>
  );
};

const TryAgain = ({ onClick }: { readonly onClick: () => void }): ReactElement => (
  <button
    type="button"
    onClick={onClick}
    className="mt-1.5 cursor-pointer rounded-control border-0 bg-surface-2 px-2.5 py-1.5 text-label font-medium text-fg ring-1 ring-line ring-inset hover:bg-hover"
  >
    Try again
  </button>
);
