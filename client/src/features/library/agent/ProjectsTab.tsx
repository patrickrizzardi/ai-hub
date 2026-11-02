import type { ReactElement } from 'react';
import { useState } from 'react';

import { DenseHeaderRow, DenseList, DenseRow } from '@/components/ui/DenseRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { TokenSummary } from '@/components/ui/TokenSummary';
import { NoteTag } from '@/components/ui/NoteTag';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import type { SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';

import type { Project } from '../api/types';
import {
  ChevronCell,
  ListToolbar,
  NameCell,
  RowDetails,
  ScopeCell,
  TagCell,
} from '../components/ListParts';
import { matchesSearch } from '../logic/libraryLists';
import { toolColumns } from './ToolsTab';

/** Why a project cannot be linked yet: still cloning, or its clone failed. */
const ProjectStatusNote = ({ project }: { readonly project: Project }): ReactElement =>
  project.status === 'cloning' ? (
    <NoteTag
      tone="outline"
      tip="The clone from GitHub is still running. It can be linked once it is ready."
    >
      cloning
    </NoteTag>
  ) : (
    <NoteTag tone="warn" tip={`The clone failed: ${project.failure ?? 'no reason given'}`}>
      clone failed
    </NoteTag>
  );

/** Where a project lives, in a few words: its GitHub address, a local path, or both. */
export const projectPlace = (project: Project): string => {
  const github = project.githubUrl?.replace(/^https:\/\//, '') ?? null;
  if (github !== null) {
    return project.workspacePath === null ? github : `${github} · local clone`;
  }
  return project.workspacePath ?? '';
};

const ProjectRow = ({
  project,
  linked,
  onToggle,
}: {
  readonly project: Project;
  readonly linked: boolean;
  readonly onToggle: () => void;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const ready = project.status === 'ready';
  return (
    <>
      <DenseRow
        columns={toolColumns}
        checked={linked}
        onCheckedChange={onToggle}
        // a project still cloning, or whose clone failed, cannot be launched in, so it cannot be
        // linked; one already linked can always be unlinked
        checkboxDisabled={!ready && !linked}
        checkboxLabel={`${linked ? 'Unlink' : 'Link'} ${project.name}`}
        checkboxTip={
          linked
            ? 'Linked: the agent may be launched in it. Untick to unlink it.'
            : 'Not linked: the agent cannot be launched in it. Tick to link it.'
        }
        expanded={open}
        onSelect={() => setOpen(!open)}
      >
        <NameCell
          name={project.name}
          on={linked}
          notes={ready ? null : <ProjectStatusNote project={project} />}
        />
        <TagCell tag={linked ? 'linked' : ''} tip="The agent may be launched in this project" />
        <ScopeCell>{projectPlace(project)}</ScopeCell>
        <ChevronCell open={open} />
      </DenseRow>
      {open ? (
        <RowDetails>
          {project.description === '' ? null : <span>{project.description}</span>}
          <span>
            {project.status === 'failed'
              ? `The clone failed: ${project.failure ?? 'no reason given'}. Agents cannot run in it.`
              : 'The agent may only run inside linked projects.'}
          </span>
        </RowDetails>
      ) : null}
    </>
  );
};

/** The projects an agent may be launched in: a project not linked here is off limits to it. */
export const ProjectsTab = ({
  projects,
  projectIds,
  onToggle,
}: {
  readonly projects: ReadonlyArray<Project>;
  readonly projectIds: ReadonlyArray<number>;
  readonly onToggle: (projectId: number, link: boolean) => void;
}): ReactElement => {
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<'all' | 'on'>('all');
  const [sort, setSort] = useState<SortState | null>(null);
  const shown = projects.filter(
    (project) =>
      (chip === 'all' || projectIds.includes(project.id)) &&
      matchesSearch(search, project.name, projectPlace(project), project.description),
  );
  const cell = (project: Project, key: string): string => {
    if (key === 'state') {
      return projectIds.includes(project.id) ? 'linked' : '';
    }
    return key === 'scope' ? projectPlace(project) : project.name;
  };
  const rows =
    sort === null
      ? shown
      : sortRows(shown, (project) => cell(project, sort.key), 'text', sort.direction);
  const header = (label: string, sortKey: string): ReactElement => (
    <SortableTableHeader
      label={label}
      sortKey={sortKey}
      kind="text"
      sort={sort}
      onSortChange={setSort}
    />
  );
  if (projects.length === 0) {
    return (
      <EmptyState
        className="h-full"
        title="No projects yet"
        description="An agent can only run inside a project it is linked to, and none exists yet. Projects are not created from the Library."
      />
    );
  }
  return (
    <>
      <ListToolbar
        noun="projects"
        search={search}
        onSearchChange={setSearch}
        chip={chip}
        onChipChange={setChip}
        chips={[
          { value: 'all', label: 'All', count: projects.length },
          {
            value: 'on',
            label: 'Linked',
            count: projectIds.length,
            tip: 'Projects this agent may be launched in',
          },
        ]}
      />
      <TokenSummary>
        <b>{projectIds.length}</b> linked · the agent can only be launched in these
      </TokenSummary>
      <DenseList label="Projects">
        <DenseHeaderRow columns={toolColumns}>
          <span />
          {header('Project', 'name')}
          {header('State', 'state')}
          {header('Where it lives', 'scope')}
          <span />
        </DenseHeaderRow>
        {rows.map((project) => (
          <ProjectRow
            key={project.id}
            project={project}
            linked={projectIds.includes(project.id)}
            onToggle={() => onToggle(project.id, !projectIds.includes(project.id))}
          />
        ))}
      </DenseList>
    </>
  );
};
