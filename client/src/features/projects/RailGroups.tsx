import type { ReactElement } from 'react';
import { useEffect, useId, useRef } from 'react';

import type { SortState } from '@/lib/sort';

import type { Project } from '../library/api/types';
import { groupCount, groupHeading, groupTitle, PinnedGroup } from './PinnedGroup';
import { PinToggle } from './PinControls';
import type { ProjectRowProps } from './ProjectRow';
import { ProjectRow } from './ProjectRow';
import { usePinEditing } from './usePinEditing';

interface RailGroupData {
  readonly pinnedMatching: ReadonlyArray<Project>;
  readonly others: ReadonlyArray<Project>;
  readonly otherCount: number;
  readonly noPinMatchesText: string;
}

interface RailGroupsProps {
  readonly projects: ReadonlyArray<Project>;
  readonly groups: RailGroupData;
  readonly sort: SortState | null;
  readonly sortLabel: (key: string) => string;
  readonly rowProps: (project: Project) => ProjectRowProps;
}

const sortAside = (sort: SortState | null, sortLabel: (key: string) => string): string | null =>
  sort === null
    ? null
    : `by ${sortLabel(sort.key).toLowerCase()} ${sort.direction === 'desc' ? '↓' : '↑'}`;

export const RailGroups = ({
  projects,
  groups,
  sort,
  sortLabel,
  rowProps,
}: RailGroupsProps): ReactElement => {
  const pins = usePinEditing(projects);
  const idBase = useId();
  const controlsByKey = useRef(new Map<string, HTMLElement>());
  const focusKey = useRef<string | null>(null);
  useEffect(() => {
    if (focusKey.current !== null) {
      controlsByKey.current.get(focusKey.current)?.focus();
      focusKey.current = null;
    }
  });
  const register =
    (key: string) =>
    (element: HTMLElement | null): void => {
      if (element === null) {
        controlsByKey.current.delete(key);
      } else {
        controlsByKey.current.set(key, element);
      }
    };
  const focusAfterRender = (key: string): void => {
    focusKey.current = key;
  };

  const byId = new Map(projects.map((project) => [project.id, project]));
  const orderedPins = pins.ids.flatMap((id) => byId.get(id) ?? []);
  const pinnedRows = pins.editing ? orderedPins : groups.pinnedMatching;
  const aside = sortAside(sort, sortLabel);

  return (
    <>
      <div aria-live="assertive" className="sr-only">
        {pins.announcement}
      </div>
      <PinnedGroup
        pins={pins}
        rows={pinnedRows}
        pinCount={orderedPins.length}
        noMatchText={groups.noPinMatchesText}
        rowProps={rowProps}
        headingId={`${idBase}-pinned`}
        helpId={`${idBase}-help`}
        register={register}
        focusAfterRender={focusAfterRender}
      />
      <section aria-labelledby={`${idBase}-other`} className="mx-2 mt-1 border-t border-line-solid">
        <div className={groupHeading}>
          <span id={`${idBase}-other`} className={groupTitle}>
            Other projects
          </span>
          <span className={groupCount}>{groups.otherCount}</span>
          {aside === null ? null : (
            <span className="ml-auto text-micro leading-none whitespace-nowrap text-faint">
              {aside}
            </span>
          )}
        </div>
        {groups.otherCount === 0 ? (
          <div className="grid px-2.5 pt-0.5 pb-3">
            <small className="text-label leading-[1.45] text-faint">Every project is pinned.</small>
          </div>
        ) : null}
        {groups.otherCount > 0 && groups.others.length === 0 ? (
          <div className="grid gap-1 px-2.5 pt-0.5 pb-3">
            <b className="text-ui leading-[1.45] font-medium text-fg">No projects match</b>
            <small className="text-label leading-[1.45] text-faint">
              Clear the search or pick another filter.
            </small>
          </div>
        ) : null}
        {groups.others.length === 0 ? null : (
          <ul
            aria-label="Other projects"
            className="m-0 grid list-none content-start gap-0 p-0 pt-0.5 pb-3"
          >
            {groups.others.map((project) => (
              <ProjectRow
                key={project.id}
                {...rowProps(project)}
                editingPins={pins.editing}
                trailing={
                  pins.editing ? (
                    <PinToggle
                      name={project.name}
                      pinned={false}
                      controlRef={register(`pin:${project.id}`)}
                      onToggle={() => {
                        pins.toggle(project.id);
                        focusAfterRender(`pin:${project.id}`);
                      }}
                    />
                  ) : undefined
                }
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
};
