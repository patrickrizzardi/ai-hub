import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { Link, useNavigate } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';

import type { ApiError } from '../../library/api/http';
import type { ArtifactRow } from '../api/types';
import type { ListRow } from '../logic/list';
import { defaultSort, sortKinds, updatedText } from '../logic/list';
import { nameOf } from '../logic/nameLookup';
import { AgentRing, KindChip, LookedUpName } from './Atoms';
import { SharingTag } from './SharingTag';

/*
 * The Artifacts list: a sortable table (cards on a phone), one row each, a click anywhere on a row
 * opens the artifact's viewer. The Artifacts page and a project's Artifacts tab both show it, so
 * their loading, error and empty states are one.
 */

const sharingSort: SortState = { key: 'sharing', direction: 'desc' };

const allColumns: ReadonlyArray<{ label: string; key: string; end?: true }> = [
  { label: 'Id', key: 'id' },
  { label: 'Title', key: 'title' },
  { label: 'Sharing', key: 'sharing' },
  { label: 'Kind', key: 'kind' },
  { label: 'Frames', key: 'frames', end: true },
  { label: 'Project', key: 'project' },
  { label: 'Made by', key: 'agent' },
  { label: 'Version', key: 'version', end: true },
  { label: 'Updated', key: 'updated', end: true },
];

const SkeletonRows = ({ columns }: { readonly columns: typeof allColumns }): ReactElement => (
  <tbody aria-hidden="true">
    {Array.from({ length: 8 }, (_, row) => (
      <tr key={row}>
        {columns.map((column) => (
          <td key={column.key} className="h-12 border-b border-line px-3.5">
            <span
              className={cx(
                'block h-2.5 animate-pulse-dot rounded-chip bg-hover',
                column.end === true && 'ml-auto',
              )}
              style={{ width: column.key === 'title' ? `${40 + ((row * 17) % 45)}%` : 72 }}
            />
          </td>
        ))}
      </tr>
    ))}
  </tbody>
);

interface ArtifactListProps {
  readonly query: UseQueryResult<Array<ArtifactRow>, ApiError>;
  /** Every row the query holds, before any filter. */
  readonly rows: ReadonlyArray<ListRow>;
  /** The rows to show: `rows` after the page's filters, in `sort` order. */
  readonly shown: ReadonlyArray<ListRow>;
  readonly sort: SortState;
  readonly onSortChange: (sort: SortState) => void;
  /** What shows when the page's filters leave none of the rows `rows` holds; a list with no filter has none. */
  readonly noMatch?: ReactElement;
  /** Leave out the Project column and the phone cards' project: every row is one project's already. */
  readonly hideProject?: boolean;
}

/** The list's loading strip, its error or empty state, or its rows. */
export const ArtifactList = ({
  query,
  rows,
  shown,
  sort,
  onSortChange,
  noMatch,
  hideProject = false,
}: ArtifactListProps): ReactElement => {
  const navigate = useNavigate();
  const now = useNow();
  const loading = query.isPending;
  const columns = hideProject
    ? allColumns.filter((column) => column.key !== 'project')
    : allColumns;
  const open = (id: string): void => {
    inBackground(Promise.resolve(navigate(`/artifacts/${id}`)));
  };
  const body = ((): ReactElement => {
    if (query.isError) {
      return (
        <EmptyState
          className="mx-auto max-w-[520px] py-16"
          icon={<Icon name="warn" size={28} className="text-crit" />}
          title="Artifacts could not be loaded"
          description={`${query.error.message} Nothing is lost: artifacts are kept in the hub’s database. Try again in a moment.`}
          action={
            <Button onClick={() => void query.refetch()}>
              <Icon name="retry" size={14} />
              Try again
            </Button>
          }
        />
      );
    }
    if (!loading && rows.length === 0) {
      return (
        <EmptyState
          className="mx-auto max-w-[520px] py-16"
          icon={<Icon name="art" size={28} />}
          title="No artifacts yet"
          description="When an agent makes a mockup, report or page with artifact_create, it appears here with its project, its maker and every version. Ask for one in any chat, for example “Draft the pricing page as an artifact”."
          action={
            <Link to="/sessions" className="inline-flex">
              <Button variant="secondary">
                <Icon name="chat" size={14} />
                Open a chat
              </Button>
            </Link>
          }
        />
      );
    }
    if (!loading && shown.length === 0 && noMatch !== undefined) {
      return noMatch;
    }
    return (
      <>
        <table className="w-full border-collapse text-ui max-sm:hidden">
          <thead>
            <tr>
              {columns.map((column) => (
                <SortableTableHeader
                  key={column.key}
                  as="th"
                  label={column.label}
                  sortKey={column.key}
                  kind={sortKinds[column.key] ?? 'text'}
                  sort={sort}
                  onSortChange={onSortChange}
                  {...(column.end === true ? { align: 'end' as const } : {})}
                  className="sticky top-0 border-b border-line-solid bg-rail px-3.5 py-2.5 text-left text-small font-medium"
                />
              ))}
            </tr>
          </thead>
          {loading ? (
            <SkeletonRows columns={columns} />
          ) : (
            <tbody>
              {shown.map(({ artifact, agent, project }) => (
                <tr
                  key={artifact.id}
                  onClick={() => open(artifact.id)}
                  className="cursor-pointer hover:bg-surface-2"
                >
                  <td className="h-12 w-[110px] border-b border-line px-3.5">
                    <ItemId id={artifact.id} />
                  </td>
                  <td className="h-12 min-w-[280px] border-b border-line px-3.5">
                    <Link
                      to={`/artifacts/${artifact.id}`}
                      title={artifact.title}
                      onClick={(event) => event.stopPropagation()}
                      className="line-clamp-1 font-medium text-fg no-underline hover:underline hover:decoration-acc-edge"
                    >
                      {artifact.title}
                    </Link>
                  </td>
                  <td className="border-b border-line px-3.5 whitespace-nowrap">
                    <SharingTag artifact={artifact} />
                  </td>
                  <td className="border-b border-line px-3.5">
                    <span className="inline-flex gap-1.5">
                      {artifact.kinds.map((kind) => (
                        <KindChip key={kind} kind={kind} />
                      ))}
                    </span>
                  </td>
                  <td className="border-b border-line px-3.5 text-right font-mono whitespace-nowrap text-prose">
                    {artifact.frameCount}
                  </td>
                  {hideProject ? null : (
                    <td
                      className={cx(
                        'border-b border-line px-3.5 whitespace-nowrap',
                        project === null ? 'text-dim' : 'text-prose',
                      )}
                    >
                      {project === null ? (
                        'No project'
                      ) : (
                        <LookedUpName lookup={project} thing="project" />
                      )}
                    </td>
                  )}
                  <td className="border-b border-line px-3.5 whitespace-nowrap text-prose">
                    <span className="inline-flex items-center gap-[7px]">
                      <AgentRing name={nameOf(agent)} />
                      <LookedUpName lookup={agent} thing="agent" />
                    </span>
                  </td>
                  <td className="border-b border-line px-3.5 text-right font-mono whitespace-nowrap text-prose">
                    v{artifact.latestVersion}
                  </td>
                  <td className="border-b border-line px-3.5 text-right whitespace-nowrap text-prose">
                    {updatedText(artifact.updatedAt, now)}
                  </td>
                </tr>
              ))}
            </tbody>
          )}
        </table>
        <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-small text-dim sm:hidden">
          Sort
          <FilterChip
            framed
            pressed
            onPressedChange={() => onSortChange(sort.key === 'sharing' ? defaultSort : sharingSort)}
            className="min-h-11"
          >
            {sort.key === 'sharing' ? 'Sharing, most open first' : 'Updated, newest first'}
          </FilterChip>
        </div>
        <ul className="m-0 list-none p-0 sm:hidden">
          {shown.map(({ artifact, agent, project }) => (
            <li key={artifact.id}>
              <Link
                to={`/artifacts/${artifact.id}`}
                className="grid gap-1 border-b border-line px-4 py-3 text-fg no-underline"
              >
                <span className="line-clamp-2 text-body font-medium">{artifact.title}</span>
                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-dim">
                  <SharingTag artifact={artifact} showNotShared={false} />
                  <ItemId id={artifact.id} />
                  {artifact.kinds.map((kind) => (
                    <KindChip key={kind} kind={kind} />
                  ))}
                  <span className="font-mono">
                    {artifact.frameCount} {artifact.frameCount === 1 ? 'frame' : 'frames'}
                  </span>
                  {hideProject ? null : (
                    <span>
                      {project === null ? (
                        'No project'
                      ) : (
                        <LookedUpName lookup={project} thing="project" />
                      )}
                    </span>
                  )}
                  <span>
                    <LookedUpName lookup={agent} thing="agent" />
                  </span>
                  <span className="font-mono">v{artifact.latestVersion}</span>
                  <span>{updatedText(artifact.updatedAt, now)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </>
    );
  })();

  return (
    <>
      {loading ? (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-line px-5 py-2.5 text-ui text-dim"
        >
          <Spinner size={13} label="Loading artifacts…" />
          Loading artifacts…
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
    </>
  );
};
