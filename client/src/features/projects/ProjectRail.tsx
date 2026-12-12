import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { Panel } from '@/components/ui/Panel';
import { SearchBox } from '@/components/ui/SearchBox';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { SessionGlyph } from '@/features/org/running/SessionGlyph';
import type { RunState } from '@/features/org/running/sessionTrees';
import { cx } from '@/lib/cx';
import type { SortState } from '@/lib/sort';

import { PinnedAllPulls } from '../pulls/list/PinnedAllPulls';
import { projectPlace } from '../library/agent/ProjectsTab';
import type { Project } from '../library/api/types';
import { useAccounts } from '../secrets/api/queries';
import { SortBar } from '../library/components/ListParts';
import type { SortColumn } from '../library/logic/libraryLists';
import { matchesSearch, sortedBy } from '../library/logic/libraryLists';
import type { ProjectActivity, ProjectState } from './projectActivity';

export type RailChip = 'all' | ProjectState;

/** The rail's search, filter chip and sort: held by the page, which clears them after a create. */
export interface RailControls {
  readonly search: string;
  readonly chip: RailChip;
  readonly sort: SortState | null;
}

export const initialRail: RailControls = {
  search: '',
  chip: 'all',
  sort: { key: 'running', direction: 'desc' },
};

const chips: ReadonlyArray<{ value: RailChip; label: string; tip?: string }> = [
  { value: 'all', label: 'All' },
  { value: 'run', label: 'Running', tip: 'At least one session working and none waiting on you' },
  {
    value: 'need',
    label: 'Needs you',
    tip: 'A session is waiting for your answer, failed or stalled',
  },
  { value: 'idle', label: 'Idle', tip: 'No session working' },
];

/** How busy a project is, high first: 2 with a session working, 1 with one needing you, else 0. */
const railTier = ({ working, attention }: ProjectActivity): 0 | 1 | 2 => {
  if (working > 0) {
    return 2;
  }
  return attention > 0 ? 1 : 0;
};

const byName = (left: Project, right: Project): number =>
  left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });

const railColumns = (
  activity: (id: number) => ProjectActivity,
): ReadonlyArray<SortColumn<Project>> => [
  { key: 'name', label: 'Name', kind: 'text', value: (project) => project.name },
  {
    key: 'running',
    label: 'Running',
    kind: 'number',
    value: (project) => railTier(activity(project.id)),
    tieBreak: byName,
  },
];

/**
 * Where a project lives, as the rail and the header print it under and beside its name: owner/repo
 * for a GitHub project, `local` for an empty local workspace (its folder is named by a random id).
 * The whole address is `projectPlace`, shown on hover.
 */
export const shortPlace = (project: Project): string =>
  project.githubUrl?.replace(/^https:\/\/github\.com\//, '') ?? 'local';

/** The projects in the rail's order, filtered and sorted as `controls` say. */
export const railRows = (
  projects: ReadonlyArray<Project>,
  activity: (id: number) => ProjectActivity,
  controls: RailControls,
): Array<Project> => {
  const shown = projects.filter(
    (project) =>
      (controls.chip === 'all' || activity(project.id).state === controls.chip) &&
      matchesSearch(
        controls.search,
        { id: project.id },
        project.name,
        projectPlace(project),
        project.description,
      ),
  );
  return sortedBy(shown, railColumns(activity), controls.sort);
};

/** How many of the projects have a session waiting on the user: what the closed rail's tab shows. */
export const projectsNeedingYou = (
  projects: ReadonlyArray<Project>,
  activity: (id: number) => ProjectActivity,
): number => projects.filter((project) => activity(project.id).state === 'need').length;

/** The mark in front of a row, hidden from assistive tech: the row's state text says the same. */
const RowMark = ({
  project,
  activity,
  fresh,
}: {
  readonly project: Project;
  readonly activity: ProjectActivity;
  readonly fresh: boolean;
}): ReactElement => {
  let state: RunState = activity.state;
  if (project.status === 'failed') {
    state = 'stall';
  } else if (activity.state === 'idle' && fresh) {
    state = 'done';
  }
  return (
    <span aria-hidden="true" className="flex">
      {project.status === 'cloning' ? <Spinner size={10} /> : <SessionGlyph state={state} />}
    </span>
  );
};

interface ProjectRowProps {
  readonly project: Project;
  readonly activity: ProjectActivity;
  readonly selected: boolean;
  /** Created on this visit and finished cloning: the row says Ready until something runs. */
  readonly fresh: boolean;
  readonly onRemove: () => void;
  /** Where the row's link goes. */
  readonly href: string;
  /** The project's own Claude account, when it has one; null while it follows the default. */
  readonly ownAccount: string | null;
}

export const stateText = (
  project: Project,
  activity: ProjectActivity,
  fresh: boolean,
): { text: string; tone: string; tip?: string } => {
  if (project.status === 'cloning') {
    return { text: 'Cloning…', tone: 'text-dim' };
  }
  if (project.status === 'failed') {
    return { text: 'The clone failed', tone: 'text-warn' };
  }
  if (activity.state === 'need') {
    return {
      text:
        activity.working > 0
          ? `${activity.attention} need you · ${activity.working} running`
          : `${activity.attention} need you`,
      tone: 'text-warn',
      tip: `${activity.attention} of ${activity.sessions} sessions need a look, ${activity.working} sessions working now`,
    };
  }
  if (activity.state === 'run') {
    return {
      text: `${activity.working} running`,
      tone: 'text-dim',
      tip: `${activity.working} sessions working now`,
    };
  }
  return fresh ? { text: 'Ready', tone: 'text-ok' } : { text: 'idle', tone: 'text-dim' };
};

const ProjectRow = ({
  project,
  activity,
  selected,
  fresh,
  onRemove,
  href,
  ownAccount,
}: ProjectRowProps): ReactElement => {
  const failed = project.status === 'failed';
  const state = stateText(project, activity, fresh);
  const stacked =
    failed || (project.status === 'ready' && activity.state === 'need' && activity.working > 0);
  const label = (
    <span
      role={project.status === 'ready' ? undefined : 'status'}
      className={cx(
        'font-mono text-meta leading-none whitespace-nowrap',
        state.tone,
        stacked && 'basis-full pl-[18px]',
      )}
    >
      {state.text}
    </span>
  );
  return (
    <li
      className={cx(
        'mx-2 grid rounded-control',
        selected && 'rounded-l-none bg-hover shadow-[inset_2px_0_0_var(--color-acc)]',
        failed && 'rounded-l-none bg-warn-soft shadow-[inset_2px_0_0_var(--color-warn)]',
        !selected && !failed && 'hover:bg-surface-2',
      )}
    >
      <Link
        to={href}
        aria-current={selected ? 'page' : undefined}
        className="grid min-w-0 gap-1 rounded-control px-2.5 py-[9px] text-fg no-underline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-acc"
      >
        <span className={cx('flex min-w-0 items-center gap-2', stacked && 'flex-wrap gap-y-1')}>
          <RowMark project={project} activity={activity} fresh={fresh} />
          <b
            className={cx(
              'min-w-0 flex-1 truncate text-row leading-normal font-medium',
              !selected && !failed && activity.state === 'idle' && !fresh && 'text-dim',
            )}
          >
            {project.name}
          </b>
          {state.tip === undefined ? label : <Tooltip content={state.tip}>{label}</Tooltip>}
        </span>
        <span className="flex min-w-0 items-baseline justify-between pl-[18px] font-mono text-meta leading-[1.2] text-faint">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <ItemId id={project.id} />
            <span className="truncate" title={projectPlace(project)}>
              {shortPlace(project)}
            </span>
          </span>
          {ownAccount === null ? null : (
            <span
              title={`Runs on ${ownAccount}, its own account rather than the default`}
              className="ml-2 max-w-[45%] flex-none truncate font-sans text-meta text-dim"
            >
              {ownAccount}
              <span className="sr-only"> (its own account rather than the default)</span>
            </span>
          )}
        </span>
      </Link>
      {failed ? (
        <div className="grid justify-items-start gap-1.5 pr-2.5 pb-[9px] pl-7 text-small leading-[1.45] text-dim">
          <span>{project.failure ?? 'The hub could not copy the repository.'}</span>
          <button
            type="button"
            onClick={onRemove}
            className="cursor-pointer border-0 bg-transparent p-0 text-small leading-[1.2] font-medium text-acc hover:text-acc-2 focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-acc"
          >
            Remove
          </button>
        </div>
      ) : null}
    </li>
  );
};

interface ProjectRailProps {
  /** Null while the first read is under way. */
  readonly projects: ReadonlyArray<Project> | null;
  /** The first read's failure, with a retry; null when it worked. */
  readonly failure: { readonly message: string; readonly retry: () => void } | null;
  readonly activity: (id: number) => ProjectActivity;
  readonly selectedId: number | null;
  readonly fresh: ReadonlySet<number>;
  readonly controls: RailControls;
  readonly onControlsChange: (controls: RailControls) => void;
  readonly onNew: () => void;
  readonly onRemove: (project: Project) => void;
  /** Where a project's row goes: its Overview, or the section open now. */
  readonly hrefOf: (projectId: number) => string;
  /** The pinned All pull requests entry above the projects. */
  readonly allPulls: {
    readonly selected: boolean;
    readonly openCount: number | null;
    readonly loading: boolean;
  };
}

/** The rail's list: its rows, or why there are none. */
const RailList = ({
  projects,
  failure,
  rows,
  activity,
  selectedId,
  fresh,
  onRemove,
  hrefOf,
}: Pick<
  ProjectRailProps,
  'projects' | 'failure' | 'activity' | 'selectedId' | 'fresh' | 'onRemove' | 'hrefOf'
> & {
  readonly rows: ReadonlyArray<Project>;
}): ReactElement => {
  const accounts = useAccounts();
  const nameOf = (project: Project): string | null =>
    accounts.data?.find((account) => account.id === project.accountId)?.name ?? null;
  if (failure !== null) {
    return (
      <div role="alert" className="grid justify-items-start gap-2 px-4 py-[22px] text-ui text-dim">
        <b className="font-medium text-fg">The projects did not load</b>
        <span>{failure.message}</span>
        <Button variant="secondary" size="sm" onClick={failure.retry}>
          Try again
        </Button>
      </div>
    );
  }
  if (projects === null) {
    return <Spinner className="mx-auto my-6" label="Loading the projects" />;
  }
  if (rows.length === 0) {
    const none = projects.length === 0;
    return (
      <div className="grid gap-1 px-4 py-[22px] text-ui text-dim">
        <b className="font-medium text-fg">{none ? 'No projects yet' : 'No projects match'}</b>
        <small className="text-label text-faint">
          {none
            ? 'A project is the workspace its agents work in. Create one with New project.'
            : 'Clear the search or pick another filter.'}
        </small>
      </div>
    );
  }
  return (
    <ul aria-label="Projects" className="m-0 grid list-none content-start gap-0 p-0 pt-0.5 pb-3">
      {rows.map((project) => (
        <ProjectRow
          key={project.id}
          project={project}
          activity={activity(project.id)}
          selected={project.id === selectedId}
          fresh={fresh.has(project.id)}
          onRemove={() => onRemove(project)}
          href={hrefOf(project.id)}
          ownAccount={nameOf(project)}
        />
      ))}
    </ul>
  );
};

/** The left rail: every project, with what it is doing, a search, state filters and a sort. */
export const ProjectRail = ({
  projects,
  failure,
  activity,
  selectedId,
  fresh,
  controls,
  onControlsChange,
  onNew,
  onRemove,
  hrefOf,
  allPulls,
}: ProjectRailProps): ReactElement => {
  const all = projects ?? [];
  const count = (chip: RailChip): number =>
    chip === 'all'
      ? all.length
      : all.filter((project) => activity(project.id).state === chip).length;
  const rows = railRows(all, activity, controls);
  return (
    <Panel tone="rail" aria-label="Projects" className="max-[1040px]:h-[360px]">
      <div className="grid flex-none gap-[7px] border-b border-line px-3.5 pt-3 pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="m-0 text-[15px] leading-[1.25] font-semibold tracking-[-0.01em]">
            Projects
          </h2>
          <Badge mono className="text-meta">
            {all.length}
          </Badge>
        </div>
        <p className="m-0 text-label leading-[1.45] text-dim">
          Pick one to see what is happening in it.
        </p>
      </div>
      <div className="grid flex-none gap-2 px-3 pt-2.5 pb-1.5">
        <Button onClick={onNew} className="w-full gap-[7px] px-3 py-[9px]">
          <Icon name="plus" size={15} className="stroke-2" />
          New project
        </Button>
        <SearchBox
          aria-label="Search projects"
          placeholder="Search projects"
          value={controls.search}
          onValueChange={(search) => onControlsChange({ ...controls, search })}
        />
        <div className="flex flex-wrap gap-0.5">
          {chips.map((chip) => (
            <FilterChip
              key={chip.value}
              pressed={controls.chip === chip.value}
              onPressedChange={() => onControlsChange({ ...controls, chip: chip.value })}
              count={count(chip.value)}
              {...(chip.tip === undefined ? {} : { tip: chip.tip })}
            >
              {chip.label}
            </FilterChip>
          ))}
        </div>
      </div>
      <div className="flex flex-none items-center gap-1 px-3 pb-1 text-micro font-medium text-faint">
        <span className="mr-1">Sort</span>
        <SortBar
          noun="projects"
          columns={railColumns(activity)}
          sort={controls.sort}
          onSortChange={(sort) => onControlsChange({ ...controls, sort })}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-line">
        <PinnedAllPulls {...allPulls} />
        <RailList
          projects={projects}
          failure={failure}
          rows={rows}
          activity={activity}
          selectedId={selectedId}
          fresh={fresh}
          onRemove={onRemove}
          hrefOf={hrefOf}
        />
      </div>
    </Panel>
  );
};
