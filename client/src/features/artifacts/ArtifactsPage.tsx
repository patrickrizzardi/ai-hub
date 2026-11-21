import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { SearchBox } from '@/components/ui/SearchBox';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { formatAgo } from '@/lib/duration';
import type { SortState } from '@/lib/sort';

import { useProjects } from '../library/api/queries';
import { useLibrarySocket } from '../library/api/useLibrarySocket';
import { useArtifacts } from './api/queries';
import { AgentRing, KindChip, useArtifactNames } from './components/Atoms';
import type { ListRow, ProjectFilter } from './logic/list';
import { countFor, defaultSort, sortKinds, visibleRows } from './logic/list';

/*
 * The Artifacts page (docs/mockups/artifacts.html, screen 1): every artifact an agent made, a
 * sortable table filtered by project chips and a search over title and agent. A click anywhere on
 * a row opens the viewer. Agents make artifacts (artifact_create), so there is no New button.
 */

const columns: ReadonlyArray<{ label: string; key: string; end?: true }> = [
  { label: 'Title', key: 'title' },
  { label: 'Kind', key: 'kind' },
  { label: 'Project', key: 'project' },
  { label: 'Made by', key: 'agent' },
  { label: 'Version', key: 'version', end: true },
  { label: 'Updated', key: 'updated', end: true },
];

const filterNameOf = (
  filter: ProjectFilter,
  projects: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): string => {
  if (filter === 'all') {
    return '';
  }
  if (filter === 'none') {
    return 'No project';
  }
  return projects.find((project) => project.id === filter)?.name ?? 'this project';
};

/** Under a day it reads as how long ago; after that, as the date. */
const updatedText = (iso: string, now: number): string => {
  const ago = now - Date.parse(iso);
  return ago < 86_400_000
    ? formatAgo(ago)
    : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

const SkeletonRows = (): ReactElement => (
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

const Header = ({
  count,
  search,
}: {
  readonly count: number | null;
  readonly search: ReactElement;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line bg-region px-5 pt-3.5 pb-3 max-sm:px-4">
    <h1 className="m-0 flex items-baseline gap-2 text-heading font-semibold">
      Artifacts
      {count === null ? null : (
        <span className="font-mono text-ui font-medium text-dim">{count}</span>
      )}
    </h1>
    <p className="m-0 min-w-[240px] flex-1 text-ui leading-normal text-dim max-sm:order-3 max-sm:basis-full">
      Pages and documents your agents made with <span className="font-mono">artifact_create</span>.
      Open one to mark it up and talk to the agent about it.
    </p>
    {search}
  </div>
);

export const ArtifactsPage = (): ReactElement => {
  useLibrarySocket();
  const navigate = useNavigate();
  const now = useNow();
  const artifacts = useArtifacts();
  const projects = useProjects();
  const names = useArtifactNames();
  const [filter, setFilter] = useState<ProjectFilter>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState>(defaultSort);

  const rows: Array<ListRow> = (artifacts.data ?? []).map((artifact) => ({
    artifact,
    agent: names.agentName(artifact.createdByAgentId),
    project: names.projectName(artifact.projectId),
  }));
  const loading = artifacts.isPending;
  const shown = visibleRows(rows, filter, query, sort);
  const filterName = filterNameOf(filter, projects.data ?? []);

  const chips: ReadonlyArray<{ value: ProjectFilter; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'none', label: 'No project' },
    ...(projects.data ?? []).map((project) => ({ value: project.id, label: project.name })),
  ];

  const open = (id: string): void => {
    inBackground(Promise.resolve(navigate(`/artifacts/${id}`)));
  };

  const body = ((): ReactElement => {
    if (artifacts.isError) {
      return (
        <EmptyState
          className="mx-auto max-w-[520px] py-16"
          icon={<Icon name="warn" size={28} className="text-crit" />}
          title="Artifacts could not be loaded"
          description={`${artifacts.error.message} Nothing is lost: artifacts are kept in the hub’s database. Try again in a moment.`}
          action={
            <Button onClick={() => void artifacts.refetch()}>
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
    if (!loading && shown.length === 0) {
      const elsewhere = rows.length - countFor(rows, filter);
      return (
        <EmptyState
          className="mx-auto max-w-[520px] py-16"
          title={query.trim() === '' ? `No artifacts in ${filterName}` : 'No artifact matches'}
          description={
            query.trim() === ''
              ? `No agent has made an artifact in this project yet. ${elsewhere} ${elsewhere === 1 ? 'artifact is' : 'artifacts are'} in other projects.`
              : 'Nothing matches that search. Clear it, or try a part of the title or the agent’s name.'
          }
          action={
            <Button
              variant="secondary"
              onClick={() => {
                setFilter('all');
                setQuery('');
              }}
            >
              Show all projects
            </Button>
          }
        />
      );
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
                  onSortChange={setSort}
                  {...(column.end === true ? { align: 'end' as const } : {})}
                  className="sticky top-0 border-b border-line-solid bg-rail px-3.5 py-2.5 text-left text-small font-medium"
                />
              ))}
            </tr>
          </thead>
          {loading ? (
            <SkeletonRows />
          ) : (
            <tbody>
              {shown.map(({ artifact, agent, project }) => (
                <tr
                  key={artifact.id}
                  onClick={() => open(artifact.id)}
                  className="cursor-pointer hover:bg-surface-2"
                >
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
                  <td className="border-b border-line px-3.5">
                    <KindChip kind={artifact.kind} />
                  </td>
                  <td
                    className={cx(
                      'border-b border-line px-3.5 whitespace-nowrap',
                      project === null ? 'text-dim' : 'text-prose',
                    )}
                  >
                    {project ?? 'No project'}
                  </td>
                  <td className="border-b border-line px-3.5 whitespace-nowrap text-prose">
                    <span className="inline-flex items-center gap-[7px]">
                      <AgentRing name={agent} />
                      {agent}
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
        <ul className="m-0 list-none p-0 sm:hidden">
          {shown.map(({ artifact, agent, project }) => (
            <li key={artifact.id}>
              <Link
                to={`/artifacts/${artifact.id}`}
                className="grid gap-1 border-b border-line px-4 py-3 text-fg no-underline"
              >
                <span className="line-clamp-2 text-body font-medium">{artifact.title}</span>
                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-dim">
                  <KindChip kind={artifact.kind} />
                  <span>{project ?? 'No project'}</span>
                  <span>{agent}</span>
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
    <div className="flex h-full min-h-0 flex-col bg-region">
      <Header
        count={loading || artifacts.isError ? null : rows.length}
        search={
          <SearchBox
            value={query}
            onValueChange={setQuery}
            aria-label="Search artifacts"
            placeholder="Search titles and agents"
            className="w-[260px] max-sm:order-2 max-sm:w-full"
          />
        }
      />
      <div
        role="group"
        aria-label="Project"
        className="flex flex-none items-center gap-1.5 overflow-x-auto border-b border-line bg-region px-5 py-2.5 max-sm:px-4"
      >
        <span className="mr-1 text-small whitespace-nowrap text-dim">Project</span>
        {chips.map((chip) => (
          <FilterChip
            key={chip.value}
            framed
            pressed={filter === chip.value}
            onPressedChange={() => setFilter(chip.value)}
            disabled={loading}
            {...(loading ? {} : { count: countFor(rows, chip.value) })}
          >
            {chip.label}
          </FilterChip>
        ))}
      </div>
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
    </div>
  );
};
