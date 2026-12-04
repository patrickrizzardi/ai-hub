import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterChip } from '@/components/ui/FilterChip';
import { SearchBox } from '@/components/ui/SearchBox';
import type { SortState } from '@/lib/sort';

import { useProjects } from '../library/api/queries';
import { useLibrarySocket } from '../library/api/useLibrarySocket';
import { useArtifacts } from './api/queries';
import { useArtifactRows } from './api/useArtifactRows';
import { ArtifactList } from './components/ArtifactList';
import { PageHead } from './components/PageHead';
import type { ProjectFilter } from './logic/list';
import { countFor, defaultSort, filterNameOf, visibleRows } from './logic/list';

/*
 * The Artifacts page (docs/mockups/artifacts.html, screen 1): every artifact an agent made, one row
 * each, a sortable table filtered by project chips and a search over title and agent. A click
 * anywhere on a row opens the artifact's viewer. Agents make artifacts (artifact_create), so there
 * is no New button.
 */

export const ArtifactsPage = (): ReactElement => {
  useLibrarySocket();
  const artifacts = useArtifacts();
  const projects = useProjects();
  const [filter, setFilter] = useState<ProjectFilter>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState>(defaultSort);

  const rows = useArtifactRows(artifacts.data);
  const loading = artifacts.isPending;
  const shown = visibleRows(rows, filter, query, sort);
  const filterName = filterNameOf(filter, projects.data ?? []);

  const chips: ReadonlyArray<{ value: ProjectFilter; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'none', label: 'No project' },
    ...(projects.data ?? []).map((project) => ({ value: project.id, label: project.name })),
  ];

  const noMatch = ((): ReactElement => {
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
  })();

  return (
    <div className="flex h-full min-h-0 flex-col bg-region">
      <PageHead
        count={loading || artifacts.isError ? null : rows.length}
        search={
          <SearchBox
            value={query}
            onValueChange={setQuery}
            aria-label="Search artifacts"
            placeholder="Search titles, agents and ids"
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
      <ArtifactList
        query={artifacts}
        rows={rows}
        shown={shown}
        sort={sort}
        onSortChange={setSort}
        noMatch={noMatch}
      />
    </div>
  );
};
