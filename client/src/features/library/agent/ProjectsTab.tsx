import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { AgentGroupProject } from '@shared/validation/Agent';

import { DenseHeaderRow, DenseList, DenseRow } from '@/components/ui/DenseRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { TokenSummary } from '@/components/ui/TokenSummary';
import { NoteTag } from '@/components/ui/NoteTag';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';
import { useMediaQuery } from '@/lib/useMediaQuery';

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
import type { ProjectGroup } from '../logic/projectSections';
import { projectSections } from '../logic/projectSections';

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

/** The columns of the Projects table: the State column is wide enough for "via Engineering". */
const projectColumns = '16px minmax(140px,1.1fr) 132px minmax(0,1.5fr) 14px';
/** On a phone the State and Where-it-lives columns fold away. */
const phoneColumns = '16px minmax(0,1fr) 14px';

const PHONE_QUERY = '(max-width: 639px)';

/** How a project reaches the agent: by a direct link, through its group, or not at all. */
type Reach = 'direct' | 'via' | 'none';

/** The State column's word for a project: where its link comes from, empty when there is none. */
const stateWord = (reach: Reach, viaName: string): string => {
  if (reach === 'via') {
    return `via ${viaName}`;
  }
  return reach === 'direct' ? 'linked' : '';
};

/** What a hover or focus on the project's box says, for each way it can be ticked. */
const boxTipFor = (
  reach: Reach,
  alsoVia: boolean,
  viaName: string,
  projectName: string,
): string => {
  if (reach === 'via') {
    return `Via ${viaName}. This agent is in the ${viaName} group, which is linked to ${projectName}. To remove it, unlink ${projectName} from ${viaName} in the org chart, or move this agent out of the group.`;
  }
  if (reach === 'none') {
    return 'Not linked: the agent cannot be launched in it. Tick to link it.';
  }
  return alsoVia
    ? `Linked directly. Untick to unlink it; the agent keeps it via ${viaName}.`
    : 'Linked: the agent may be launched in it. Untick to unlink it.';
};

/** The notes beside a project's name: its clone state, and how a group gives it too. */
const ProjectNotes = ({
  project,
  reach,
  alsoVia,
  viaName,
  phone,
}: {
  readonly project: Project;
  readonly reach: Reach;
  readonly alsoVia: boolean;
  readonly viaName: string;
  readonly phone: boolean;
}): ReactElement => (
  <>
    {project.status === 'ready' ? null : <ProjectStatusNote project={project} />}
    {reach === 'via' && phone ? <NoteTag tone="neutral">via {viaName}</NoteTag> : null}
    {alsoVia ? (
      <NoteTag
        tone="outline-strong"
        tip={`${viaName} is linked to it too: unticking here keeps it via ${viaName}`}
      >
        also via {viaName}
      </NoteTag>
    ) : null}
  </>
);

const ProjectRow = ({
  project,
  reach,
  group,
  alsoVia,
  phone,
  indent,
  onToggle,
}: {
  readonly project: Project;
  readonly reach: Reach;
  /** The group the agent is in, when it has one. */
  readonly group: ProjectGroup | null;
  /** The project is linked directly and its group gives it too. */
  readonly alsoVia: boolean;
  readonly phone: boolean;
  readonly indent: boolean;
  readonly onToggle: () => void;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const ready = project.status === 'ready';
  const linked = reach !== 'none';
  const viaName = group?.name ?? '';
  return (
    <>
      <DenseRow
        columns={phone ? phoneColumns : projectColumns}
        touch
        indent={indent}
        checked={linked}
        onCheckedChange={onToggle}
        checkboxLocked={reach === 'via'}
        // a project still cloning, or whose clone failed, cannot be launched in, so it cannot be
        // linked; one already linked can always be unlinked
        checkboxDisabled={!ready && !linked}
        checkboxLabel={
          reach === 'via'
            ? `${project.name}, via ${viaName}`
            : `${linked ? 'Unlink' : 'Link'} ${project.name}`
        }
        checkboxTip={boxTipFor(reach, alsoVia, viaName, project.name)}
        expanded={open}
        onSelect={() => setOpen(!open)}
      >
        <NameCell
          name={project.name}
          on={linked}
          notes={
            <ProjectNotes
              project={project}
              reach={reach}
              alsoVia={alsoVia}
              viaName={viaName}
              phone={phone}
            />
          }
        />
        {phone ? null : (
          <>
            <TagCell
              tag={stateWord(reach, viaName)}
              dim={reach === 'via'}
              tip="The agent may be launched in this project"
            />
            <ScopeCell>{projectPlace(project)}</ScopeCell>
          </>
        )}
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

/** A section's header in the grouped list: what the projects under it have in common. Not foldable. */
const SectionHead = ({
  label,
  muted = false,
  source,
  count,
  link,
  phone,
}: {
  readonly label: string;
  readonly muted?: boolean;
  readonly source?: string;
  readonly count?: string;
  readonly link?: ReactElement;
  readonly phone: boolean;
}): ReactElement => (
  <div
    role="row"
    className={cx(
      'grid h-group-head items-center gap-3 border-b border-line bg-bg px-2.5 text-ui leading-none',
      phone
        ? 'grid-cols-[16px_auto_minmax(0,1fr)_auto]'
        : 'grid-cols-[16px_auto_auto_minmax(0,1fr)_auto_14px]',
    )}
  >
    <span />
    <b className={cx('font-semibold', muted && 'text-dim')}>{label}</b>
    {phone ? <span /> : null}
    {phone ? null : (
      <span className="font-mono text-micro font-medium whitespace-nowrap text-faint">
        {source}
      </span>
    )}
    {phone ? null : <span className="truncate text-small text-dim">{count}</span>}
    {link ?? <span />}
    {phone ? null : <span />}
  </div>
);

/**
 * The projects an agent may be launched in: a project not linked here is off limits to it. When
 * the agent's group has projects linked, the list is grouped by why each is there: "Via <Group>"
 * (locked ticks: the group gives them), "Linked directly" and "Not linked". A project both ways sits
 * under "Linked directly", because its box removes only the direct link.
 */
export const ProjectsTab = ({
  projects,
  projectIds,
  groupProjects,
  onToggle,
}: {
  readonly projects: ReadonlyArray<Project>;
  /** The projects linked to the agent directly: what Save writes. */
  readonly projectIds: ReadonlyArray<number>;
  /** The projects its org group gives it, which only the org chart changes. */
  readonly groupProjects: ReadonlyArray<AgentGroupProject>;
  readonly onToggle: (projectId: number, link: boolean) => void;
}): ReactElement => {
  const [search, setSearch] = useState('');
  const [chip, setChip] = useState<'all' | 'on'>('all');
  const [sort, setSort] = useState<SortState | null>(null);
  const phone = useMediaQuery(PHONE_QUERY);
  const via = new Set(groupProjects.map((entry) => entry.projectId));
  const reachOf = (project: Project): Reach => {
    if (projectIds.includes(project.id)) {
      return 'direct';
    }
    return via.has(project.id) ? 'via' : 'none';
  };
  const shown = projects.filter(
    (project) =>
      (chip === 'all' || reachOf(project) !== 'none') &&
      matchesSearch(search, project.name, projectPlace(project), project.description),
  );
  const sections = projectSections(shown, projectIds, groupProjects);
  const { group, counts } = sections;
  const cell = (project: Project, key: string): string => {
    if (key === 'state') {
      return stateWord(reachOf(project), group?.name ?? '');
    }
    return key === 'scope' ? projectPlace(project) : project.name;
  };
  const ordered = (rows: ReadonlyArray<Project>): ReadonlyArray<Project> =>
    sort === null
      ? rows
      : sortRows(rows, (project) => cell(project, sort.key), 'text', sort.direction);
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
  const row = (project: Project, indent: boolean): ReactElement => (
    <ProjectRow
      key={project.id}
      project={project}
      reach={reachOf(project)}
      group={group}
      alsoVia={reachOf(project) === 'direct' && via.has(project.id)}
      phone={phone}
      indent={indent}
      onToggle={() => onToggle(project.id, !projectIds.includes(project.id))}
    />
  );
  const grouped = group !== null;
  const alsoDirect = counts.both;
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
            count: counts.linked,
            tip: grouped
              ? 'Projects this agent may be launched in, directly or through its group'
              : 'Projects this agent may be launched in',
          },
        ]}
      />
      <TokenSummary>
        <b>{counts.linked}</b> linked
        {grouped ? (
          <>
            : <b>{counts.viaGroup}</b> via {group.name}, <b>{counts.direct}</b> directly,{' '}
            <b>{counts.both}</b> both
          </>
        ) : null}
        {phone ? null : ' · the agent can only be launched in these'}
      </TokenSummary>
      <DenseList label="Projects">
        {phone ? null : (
          <DenseHeaderRow columns={projectColumns}>
            <span />
            {header('Project', 'name')}
            {header('State', 'state')}
            {header('Where it lives', 'scope')}
            <span />
          </DenseHeaderRow>
        )}
        {grouped ? (
          <>
            {sections.via.length === 0 ? null : (
              <>
                <SectionHead
                  label={`Via ${group.name}`}
                  source="org group"
                  count={`${sections.via.length} ${sections.via.length === 1 ? 'project' : 'projects'}${
                    alsoDirect === 0
                      ? ''
                      : ` · ${alsoDirect} more ${alsoDirect === 1 ? 'is' : 'are'} also linked directly`
                  }`}
                  link={
                    <Link
                      to={`/org?group=${group.id}`}
                      className="justify-self-end text-small text-acc underline decoration-acc/35 underline-offset-[3px]"
                    >
                      {phone ? 'Org chart' : 'Open in org chart'}
                    </Link>
                  }
                  phone={phone}
                />
                {ordered(sections.via).map((project) => row(project, true))}
              </>
            )}
            {sections.direct.length === 0 ? null : (
              <>
                <SectionHead
                  label="Linked directly"
                  count={`${sections.direct.length} ${sections.direct.length === 1 ? 'project' : 'projects'}`}
                  phone={phone}
                />
                {ordered(sections.direct).map((project) => row(project, true))}
              </>
            )}
            {sections.rest.length === 0 ? null : (
              <>
                <SectionHead
                  label="Not linked"
                  muted
                  count={`${sections.rest.length} ${sections.rest.length === 1 ? 'project' : 'projects'}`}
                  phone={phone}
                />
                {ordered(sections.rest).map((project) => row(project, true))}
              </>
            )}
          </>
        ) : (
          ordered(shown).map((project) => row(project, false))
        )}
      </DenseList>
    </>
  );
};
