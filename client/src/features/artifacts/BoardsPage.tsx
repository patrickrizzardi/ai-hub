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
import type { SortState } from '@/lib/sort';

import { useProjects } from '../library/api/queries';
import { useLibrarySocket } from '../library/api/useLibrarySocket';
import { useBoards } from './api/boardQueries';
import { useArtifacts } from './api/queries';
import { AgentRing, useArtifactNames } from './components/Atoms';
import { PageHead } from './components/PageHead';
import type { BoardListRow } from './logic/boardList';
import { boardCountFor, boardDefaultSort, boardSortKinds, visibleBoards } from './logic/boardList';
import type { ProjectFilter } from './logic/list';
import { filterNameOf, updatedText } from './logic/list';

/*
 * The Artifacts page's Boards view (docs/mockups/artifact-boards.html, screen 1): every board an
 * agent made, a sortable table filtered by project chips and a search over title and agent. A click
 * anywhere on a row opens the board. Agents make boards (artifact_board_create), so there is no
 * New button.
 */

const columns: ReadonlyArray<{ label: string; key: string; end?: true }> = [
  { label: 'Title', key: 'title' },
  { label: 'Project', key: 'project' },
  { label: 'Frames', key: 'frames', end: true },
  { label: 'Made by', key: 'agent' },
  { label: 'Updated', key: 'updated', end: true },
];

const framesText = (count: number): string => `${count} ${count === 1 ? 'frame' : 'frames'}`;

export const BoardsPage = (): ReactElement => {
  useLibrarySocket();
  const navigate = useNavigate();
  const now = useNow();
  const boards = useBoards();
  const artifacts = useArtifacts();
  const projects = useProjects();
  const names = useArtifactNames();
  const [filter, setFilter] = useState<ProjectFilter>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState>(boardDefaultSort);

  const rows: Array<BoardListRow> = (boards.data ?? []).map((board) => ({
    board,
    agent: names.agentName(board.createdByAgentId),
    project: names.projectName(board.projectId),
  }));
  const loading = boards.isPending;
  const shown = visibleBoards(rows, filter, query, sort);
  const filterName = filterNameOf(filter, projects.data ?? []);
  const chips: ReadonlyArray<{ value: ProjectFilter; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'none', label: 'No project' },
    ...(projects.data ?? []).map((project) => ({ value: project.id, label: project.name })),
  ];
  const open = (id: string): void => {
    inBackground(Promise.resolve(navigate(`/artifacts/boards/${id}`)));
  };

  const body = ((): ReactElement => {
    if (boards.isError) {
      return (
        <EmptyState
          className="mx-auto max-w-[520px] py-16"
          icon={<Icon name="warn" size={28} className="text-crit" />}
          title="Boards could not be loaded"
          description={`${boards.error.message} Nothing is lost: boards are kept in the hub’s database. Try again in a moment.`}
          action={
            <Button onClick={() => void boards.refetch()}>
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
          icon={<Icon name="layers" size={28} />}
          title="No boards yet"
          description="A board puts several artifacts side by side on one canvas you can pan and zoom, with one chat. An agent makes one with artifact_board_create, or with artifact_create given a board. Ask for one in any chat, for example “Put the three pricing page options on one board”."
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
      const elsewhere = rows.length - boardCountFor(rows, filter);
      return (
        <EmptyState
          className="mx-auto max-w-[520px] py-16"
          title={query.trim() === '' ? `No boards in ${filterName}` : 'No board matches'}
          description={
            query.trim() === ''
              ? `No agent has made a board in this project yet. ${elsewhere} ${elsewhere === 1 ? 'board is' : 'boards are'} in other projects.`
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
                  kind={boardSortKinds[column.key] ?? 'text'}
                  sort={sort}
                  onSortChange={setSort}
                  {...(column.end === true ? { align: 'end' as const } : {})}
                  className="sticky top-0 border-b border-line-solid bg-rail px-3.5 py-2.5 text-left text-small font-medium"
                />
              ))}
            </tr>
          </thead>
          {loading ? (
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
                        style={{
                          width: column.key === 'title' ? `${40 + ((row * 17) % 45)}%` : 72,
                        }}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ) : (
            <tbody>
              {shown.map(({ board, agent, project }) => (
                <tr
                  key={board.id}
                  onClick={() => open(board.id)}
                  className="cursor-pointer hover:bg-surface-2"
                >
                  <td className="h-12 min-w-[280px] border-b border-line px-3.5">
                    <Link
                      to={`/artifacts/boards/${board.id}`}
                      title={board.title}
                      onClick={(event) => event.stopPropagation()}
                      className="line-clamp-1 font-medium text-fg no-underline hover:underline hover:decoration-acc-edge"
                    >
                      {board.title}
                    </Link>
                  </td>
                  <td
                    className={cx(
                      'border-b border-line px-3.5 whitespace-nowrap',
                      project === null ? 'text-dim' : 'text-prose',
                    )}
                  >
                    {project ?? 'No project'}
                  </td>
                  <td
                    className={cx(
                      'border-b border-line px-3.5 text-right font-mono whitespace-nowrap',
                      board.frameCount === 0 ? 'text-dim' : 'text-prose',
                    )}
                  >
                    {board.frameCount}
                  </td>
                  <td className="border-b border-line px-3.5 whitespace-nowrap text-prose">
                    <span className="inline-flex items-center gap-[7px]">
                      <AgentRing name={agent} />
                      {agent}
                    </span>
                  </td>
                  <td className="border-b border-line px-3.5 text-right whitespace-nowrap text-prose">
                    {updatedText(board.updatedAt, now)}
                  </td>
                </tr>
              ))}
            </tbody>
          )}
        </table>
        <ul className="m-0 list-none p-0 sm:hidden">
          {shown.map(({ board, agent, project }) => (
            <li key={board.id}>
              <Link
                to={`/artifacts/boards/${board.id}`}
                className="grid gap-1 border-b border-line px-4 py-3 text-fg no-underline"
              >
                <span className="line-clamp-2 text-body font-medium">{board.title}</span>
                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-dim">
                  <span className="rounded-chip bg-surface-2 px-[7px] py-1 font-mono ring-1 ring-line ring-inset">
                    {framesText(board.frameCount)}
                  </span>
                  <span>{project ?? 'No project'}</span>
                  <span>{agent}</span>
                  <span>{updatedText(board.updatedAt, now)}</span>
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
      <PageHead
        view="boards"
        counts={{
          artifacts: artifacts.data?.length ?? null,
          boards: loading || boards.isError ? null : rows.length,
        }}
        search={
          <SearchBox
            value={query}
            onValueChange={setQuery}
            aria-label="Search boards"
            placeholder="Search board titles and agents"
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
            {...(loading ? {} : { count: boardCountFor(rows, chip.value) })}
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
          <Spinner size={13} label="Loading boards…" />
          Loading boards…
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
    </div>
  );
};
