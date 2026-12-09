import type { ReactElement } from 'react';

import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import type { ShownLoad } from '../logic/allPullsModel';
import { openCountOf } from '../logic/allPullsModel';

const chipFit = 'inline-flex items-center max-sm:min-h-10 max-sm:px-3 max-sm:flex-none';

const LoadMark = ({ load }: { readonly load: ShownLoad }): ReactElement | null => {
  if (load.kind === 'loading') {
    return <Spinner size={10} label={`Reading ${load.project.name}`} className="ml-[5px]" />;
  }
  if (load.kind === 'failed') {
    return <Icon name="warn" size={12} className="ml-[5px]" />;
  }
  return null;
};

interface ProjectChipsProps {
  readonly loads: ReadonlyArray<ShownLoad>;
  readonly projectId: number | null;
  readonly allCount: number | null;
  readonly allLoading: boolean;
  readonly onProjectChange: (projectId: number | null) => void;
}

export const ProjectChips = ({
  loads,
  projectId,
  allCount,
  allLoading,
  onProjectChange,
}: ProjectChipsProps): ReactElement => (
  <div
    role="group"
    aria-label="Project"
    className="flex flex-wrap gap-0.5 max-sm:-mx-4 max-sm:[scrollbar-width:none] max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4"
  >
    <FilterChip
      pressed={projectId === null}
      onPressedChange={() => onProjectChange(null)}
      className={chipFit}
      {...(allCount === null ? {} : { count: allCount })}
    >
      All projects
      {allLoading ? <Spinner size={10} label="Reading projects" className="ml-[5px]" /> : null}
    </FilterChip>
    {loads.map((load) => (
      <FilterChip
        key={load.project.id}
        pressed={projectId === load.project.id}
        onPressedChange={() => onProjectChange(load.project.id)}
        className={cx(chipFit, load.kind === 'failed' && 'text-crit!')}
        {...(load.kind === 'ok' ? { count: openCountOf(load) } : {})}
      >
        {load.project.name}
        <LoadMark load={load} />
      </FilterChip>
    ))}
  </div>
);
