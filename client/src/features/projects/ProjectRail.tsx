import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { Panel } from '@/components/ui/Panel';
import { SearchBox } from '@/components/ui/SearchBox';
import { Spinner } from '@/components/ui/Spinner';
import type { SortState } from '@/lib/sort';
import { compareNames } from '@/lib/sort';

import { PinnedAllPulls } from '../pulls/list/PinnedAllPulls';
import { projectPlace } from '../library/agent/ProjectsTab';
import type { Project } from '../library/api/types';
import { useAccounts } from '../secrets/api/queries';
import { SortBar } from '../library/components/ListParts';
import type { SortColumn } from '../library/logic/libraryLists';
import { matchesSearch, sortedBy } from '../library/logic/libraryLists';
import type { ProjectActivity, ProjectState } from './projectActivity';
import { pinnedProjects } from './pinOrder';
import { RailGroups } from './RailGroups';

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

const railColumns = (
  activity: (id: number) => ProjectActivity,
): ReadonlyArray<SortColumn<Project>> => [
  { key: 'name', label: 'Name', kind: 'text', value: (project) => project.name },
  {
    key: 'running',
    label: 'Running',
    kind: 'number',
    value: (project) => railTier(activity(project.id)),
    tieBreak: (left, right) => compareNames(left.name, right.name),
  },
];

interface RailGroupsOf {
  readonly pinnedMatching: Array<Project>;
  readonly others: Array<Project>;
  readonly otherCount: number;
  readonly pinCount: number;
}

const filterLabel: Record<RailChip, string> = {
  all: 'All',
  run: 'Running',
  need: 'Needs you',
  idle: 'Idle',
};

const railGroups = (
  projects: ReadonlyArray<Project>,
  activity: (id: number) => ProjectActivity,
  controls: RailControls,
): RailGroupsOf => {
  const pinned = pinnedProjects(projects);
  const unpinned = projects.filter((project) => typeof project.pinPosition !== 'number');
  const isShown = (project: Project): boolean =>
    (controls.chip === 'all' || activity(project.id).state === controls.chip) &&
    matchesSearch(
      controls.search,
      { id: project.id },
      project.name,
      projectPlace(project),
      project.description,
    );
  return {
    pinnedMatching: pinned.filter(isShown),
    others: sortedBy(unpinned.filter(isShown), railColumns(activity), controls.sort),
    otherCount: unpinned.length,
    pinCount: pinned.length,
  };
};

const noPinMatchesText = (pinCount: number, controls: RailControls): string => {
  const what = controls.search === '' ? `“${filterLabel[controls.chip]}”` : 'the search';
  return `None of your ${pinCount} pins match ${what}.`;
};

/** The projects in the rail's order: the pinned ones in their order, then the rest as `controls` sort them. */
export const railRows = (
  projects: ReadonlyArray<Project>,
  activity: (id: number) => ProjectActivity,
  controls: RailControls,
): Array<Project> => {
  const groups = railGroups(projects, activity, controls);
  return [...groups.pinnedMatching, ...groups.others];
};

/** How many of the projects have a session waiting on the user: what the closed rail's tab shows. */
export const projectsNeedingYou = (
  projects: ReadonlyArray<Project>,
  activity: (id: number) => ProjectActivity,
): number => projects.filter((project) => activity(project.id).state === 'need').length;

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

/** The rail's list: its pinned and other projects, or why there are none. */
const RailList = ({
  projects,
  failure,
  groups,
  controls,
  activity,
  selectedId,
  fresh,
  onRemove,
  hrefOf,
}: Pick<
  ProjectRailProps,
  'projects' | 'failure' | 'activity' | 'selectedId' | 'fresh' | 'onRemove' | 'hrefOf' | 'controls'
> & {
  readonly groups: RailGroupsOf;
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
  if (projects.length === 0) {
    return (
      <div className="grid gap-1 px-4 py-[22px] text-ui text-dim">
        <b className="font-medium text-fg">No projects yet</b>
        <small className="text-label text-faint">
          A project is the workspace its agents work in. Create one with New project.
        </small>
      </div>
    );
  }
  return (
    <RailGroups
      projects={projects}
      groups={{ ...groups, noPinMatchesText: noPinMatchesText(groups.pinCount, controls) }}
      sort={controls.sort}
      sortLabel={(key) => railColumns(activity).find((column) => column.key === key)?.label ?? key}
      rowProps={(project) => ({
        project,
        activity: activity(project.id),
        selected: project.id === selectedId,
        fresh: fresh.has(project.id),
        onRemove: () => onRemove(project),
        href: hrefOf(project.id),
        ownAccount: nameOf(project),
      })}
    />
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
  const groups = railGroups(all, activity, controls);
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
          groups={groups}
          controls={controls}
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
