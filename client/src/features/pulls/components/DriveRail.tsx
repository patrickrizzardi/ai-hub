import type { ReactElement } from 'react';
import { useState } from 'react';

import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import { useArtifact } from '../../artifacts/api/queries';
import { formatClock, proofMediaUrl } from '../../artifacts/logic/proofFrames';
import type {
  CiFacts,
  CiSummary,
  CoverageSummary,
  TaggedDrive,
  TouchedEntry,
} from '../logic/proofModel';
import { provesPaths } from '../logic/proofModel';
import { DriveStatusChip, TagChip } from './DriveStatusChip';

const RailTitle = ({
  title,
  count,
  aside,
}: {
  readonly title: string;
  readonly count?: string;
  readonly aside?: string;
}): ReactElement => (
  <div className="flex items-center gap-2 border-b border-line px-3.5 py-2.5">
    <h2 className="m-0 text-ui font-semibold">{title}</h2>
    {count === undefined ? null : (
      <span className="rounded-chip bg-surface-3 px-1.5 py-0.5 font-mono text-micro font-medium text-dim">
        {count}
      </span>
    )}
    {aside === undefined ? null : <span className="ml-auto text-small text-dim">{aside}</span>}
  </div>
);

const DriveRow = ({
  entry,
  agentName,
  selected,
  onSelect,
}: {
  readonly entry: TaggedDrive;
  readonly agentName: string | null;
  readonly selected: boolean;
  readonly onSelect: () => void;
}): ReactElement => {
  const { drive, tag } = entry;
  const artifact = useArtifact(drive.artifactId ?? '');
  const firstShot = artifact.data?.frames.find((frame) => frame.kind === 'screenshot');
  const shots = artifact.data?.frames.filter((frame) => frame.kind === 'screenshot').length ?? 0;
  const seconds =
    drive.endedAt === null
      ? null
      : (Date.parse(drive.endedAt) - Date.parse(drive.startedAt)) / 1000;
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cx(
          'flex min-h-11 w-full cursor-pointer items-start gap-3 border-b border-line px-3.5 py-2.5 text-left hover:bg-surface-2',
          selected ? 'bg-hover shadow-[inset_2px_0_0_var(--color-acc)]' : '',
        )}
      >
        <span className="relative grid h-[57px] w-24 flex-none place-items-center overflow-hidden rounded-chip bg-black ring-1 ring-line-strong">
          {firstShot === undefined ? (
            <Icon name="play" size={16} className="text-dim" />
          ) : (
            <img
              src={proofMediaUrl(firstShot.content)}
              alt=""
              className="size-full object-cover object-top"
            />
          )}
        </span>
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex items-center gap-1.5">
            <TagChip tag={tag} />
            <span className="min-w-0 truncate text-ui font-medium">{agentName ?? 'Agent'}</span>
            <span className="ml-auto">
              <DriveStatusChip status={drive.status} />
            </span>
          </span>
          <span className="font-mono text-meta text-dim">
            {drive.sessionId === null ? 'no session' : `${drive.sessionId.slice(0, 8)}…`}
            {seconds === null ? '' : ` · ${formatClock(seconds)}`} · {drive.routes.length}{' '}
            {drive.routes.length === 1 ? 'route' : 'routes'}
            {drive.artifactId === null ? '' : ` · ${shots} ${shots === 1 ? 'shot' : 'shots'}`}
          </span>
        </span>
      </button>
    </li>
  );
};

interface DriveListProps {
  readonly drives: ReadonlyArray<TaggedDrive>;
  readonly agentNameOf: (sessionId: string | null) => string | null;
  readonly selectedId: string | null;
  readonly onSelect: (driveId: string) => void;
  readonly headLabel: string;
}

export const DriveList = ({
  drives,
  agentNameOf,
  selectedId,
  onSelect,
  headLabel,
}: DriveListProps): ReactElement => (
  <section aria-label="Drives">
    <RailTitle title="Drives" count={String(drives.length)} aside={`on head ${headLabel}`} />
    <ul className="m-0 list-none p-0">
      {drives.map((entry) => (
        <DriveRow
          key={entry.drive.id}
          entry={entry}
          agentName={agentNameOf(entry.drive.sessionId)}
          selected={entry.drive.id === selectedId}
          onSelect={() => onSelect(entry.drive.id)}
        />
      ))}
    </ul>
  </section>
);

interface CoverageProps {
  readonly entries: ReadonlyArray<TouchedEntry>;
  readonly drives: ReadonlyArray<TaggedDrive>;
  readonly coverage: CoverageSummary;
  readonly mapNote: string | null;
}

export const CoverageGrid = ({
  entries,
  drives,
  coverage,
  mapNote,
}: CoverageProps): ReactElement => (
  <section aria-label="Coverage" className="border-t border-line-solid">
    <RailTitle
      title="Coverage"
      count={`${coverage.driven} of ${coverage.touched}`}
      {...(mapNote === null ? {} : { aside: mapNote })}
    />
    {entries.length === 0 ? (
      <p className="m-0 px-3.5 py-3 text-label text-dim">
        No feature-map path is touched by this PR.
      </p>
    ) : (
      <table className="w-full border-collapse text-label">
        <thead>
          <tr>
            <th scope="col" className="px-3.5 py-1.5 text-left text-meta font-semibold text-dim">
              Path touched
            </th>
            {drives.map(({ tag }) => (
              <th key={tag} scope="col" className="px-1.5 py-1.5 text-meta font-semibold text-dim">
                {tag}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id} className="border-t border-line">
              <th scope="row" className="px-3.5 py-[7px] text-left font-normal">
                <div>{entry.title}</div>
                <div className="font-mono text-micro text-dim">
                  {entry.id} · {entry.fileCount} {entry.fileCount === 1 ? 'file' : 'files'}
                </div>
              </th>
              {drives.map(({ drive, tag }) => (
                <td key={tag} className="text-center">
                  {provesPaths(drive) && entry.drivenBy.includes(drive.id) ? (
                    <Icon name="checkCircle" size={15} className="inline text-ok" />
                  ) : (
                    <span aria-hidden="true" className="text-dim">
                      –
                    </span>
                  )}
                  {provesPaths(drive) && entry.drivenBy.includes(drive.id) ? (
                    <span className="sr-only">visited by {tag}</span>
                  ) : (
                    <span className="sr-only">not visited by {tag}</span>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    )}
    <div className="border-t border-line px-3.5 py-2.5 text-label">
      {coverage.undriven.length === 0 ? (
        <span className="flex items-center gap-2 text-dim">
          <Icon name="checkCircle" size={14} className="text-ok" />
          Undriven paths: none
        </span>
      ) : (
        <div>
          <h3 className="m-0 mb-1.5 text-meta font-semibold text-dim">
            Undriven paths · {coverage.undriven.length}
          </h3>
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {coverage.undriven.map((entry) => (
              <li key={entry.id} className="flex items-start gap-2">
                <Icon name="crossCircle" size={14} className="mt-px flex-none text-crit" />
                <span className="min-w-0 flex-1">
                  <span className="block text-fg">{entry.title}</span>
                  <span className="block font-mono text-micro text-dim">
                    {entry.id} · {entry.fileCount} {entry.fileCount === 1 ? 'file' : 'files'}
                  </span>
                </span>
                <span className="rounded-chip bg-crit-soft px-1.5 py-0.5 text-small text-crit ring-1 ring-crit-edge ring-inset">
                  Not driven
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  </section>
);

const checkIcon = (verdict: CiFacts['checks'][number]['verdict']): ReactElement => {
  if (verdict === 'pass') {
    return <Icon name="check" size={13} className="text-ok" />;
  }
  if (verdict === 'fail') {
    return <Icon name="crossCircle" size={13} className="text-crit" />;
  }
  if (verdict === 'pending') {
    return <Spinner size={12} label="Running" />;
  }
  return <Icon name="circle" size={12} className="text-dim" />;
};

const verdictWord: Record<CiFacts['checks'][number]['verdict'], string> = {
  pass: 'passed',
  fail: 'failed',
  pending: 'running',
  skipped: 'skipped',
};

export const CiPanel = ({
  summary,
  ci,
}: {
  readonly summary: CiSummary;
  readonly ci: CiFacts | null;
}): ReactElement => {
  const [shown, setShown] = useState(false);
  const checks = ci?.checks ?? [];
  const open = summary.state === 'passed' ? shown : true;
  const title =
    summary.state === 'passed'
      ? 'CI passed'
      : summary.state === 'failed'
        ? 'CI failed'
        : summary.state === 'running'
          ? 'CI running'
          : 'No CI result';
  const count =
    summary.state === 'none'
      ? undefined
      : summary.state === 'passed'
        ? `${summary.done} of ${summary.total}`
        : `${summary.done} of ${summary.total} done`;
  return (
    <section aria-label="CI" className="border-t border-line-solid">
      <div className="flex items-center gap-2 px-3.5 py-2.5">
        <Icon
          name={
            summary.state === 'failed'
              ? 'crossCircle'
              : summary.state === 'passed'
                ? 'checkCircle'
                : 'clock'
          }
          size={14}
          className={
            summary.state === 'passed'
              ? 'text-ok'
              : summary.state === 'failed'
                ? 'text-crit'
                : 'text-dim'
          }
        />
        <h2 className="m-0 text-ui font-semibold">{title}</h2>
        {count === undefined ? null : (
          <span className="rounded-chip bg-surface-3 px-1.5 py-0.5 font-mono text-micro font-medium text-dim">
            {count}
          </span>
        )}
        {summary.state === 'passed' ? (
          <button
            type="button"
            aria-expanded={shown}
            onClick={() => setShown((held) => !held)}
            className="ml-auto inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-control px-2 text-label text-dim hover:bg-surface-2 hover:text-fg"
          >
            {shown ? 'Hide checks' : 'Show checks'}
            <Icon name="down" size={11} />
          </button>
        ) : null}
      </div>
      {open && checks.length > 0 ? (
        <ul className="m-0 list-none border-t border-line p-0">
          {checks.map((check) => (
            <li
              key={check.name}
              className="flex min-h-8 items-center gap-2 px-3.5 py-1.5 text-label"
            >
              {checkIcon(check.verdict)}
              <span className="min-w-0 flex-1 truncate">{check.name}</span>
              <span className="font-mono text-small text-dim">{verdictWord[check.verdict]}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
};
