import type { ReactElement } from 'react';
import { useMemo } from 'react';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { useBoard } from '@/features/board/api/queries';
import { isClosed } from '@/features/board/logic/model';
import type { BoardScope } from '@/features/board/logic/state';
import { ProjectBoard } from '@/features/board/ProjectBoard';

import type { Project } from '../library/api/types';
import { libraryCount, ProjectLibrary, useProjectLibrary } from './ProjectLibrary';

/** The right column's two lists; on a phone the page's Org / Board / Library switch picks one. */
export type RightTab = 'board' | 'library';

export interface ProjectRightProps {
  readonly project: Project;
  /** Which list shows: the column's own tabs on a wide screen, the page's switch on a phone. */
  readonly tab: RightTab;
  readonly onTabChange: (tab: RightTab) => void;
}

/**
 * The project's open cards (neither done nor cancelled), for the Board tab's count. It reads the
 * same query the board below it reads, so it costs no request of its own and moves with every push.
 */
const useOpenCards = (projectId: number): number | undefined => {
  const scope = useMemo<BoardScope>(() => ({ kind: 'project', projectId }), [projectId]);
  const board = useBoard(scope);
  return board.data?.tasks.filter((task) => !isClosed(task)).length;
};

const trigger = 'px-2.5 pt-3 pb-[11px]';
// both lists stay mounted, so a switch keeps the board's open card and the Library's filters
const pane = 'min-h-0 flex-1 data-[state=inactive]:hidden';

/**
 * The right column of a project: tabs for its task board and its Library, then the chosen one
 * filling the column's height. The page holds the tab, so the phone's switch and these tabs stay
 * in step; on a phone the tabs are hidden and the switch alone picks.
 */
export const ProjectRight = ({ project, tab, onTabChange }: ProjectRightProps): ReactElement => {
  const openCards = useOpenCards(project.id);
  const library = useProjectLibrary(project.id);
  const libraryTotal = libraryCount(library);
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => onTabChange(value === 'library' ? 'library' : 'board')}
      className="flex min-h-0 flex-1 flex-col"
    >
      <TabsList aria-label="Board and Library" className="gap-0.5 px-2 max-[760px]:hidden">
        <TabsTrigger
          value="board"
          className={trigger}
          {...(openCards === undefined ? {} : { count: openCards })}
        >
          Board
        </TabsTrigger>
        <TabsTrigger
          value="library"
          className={trigger}
          {...(libraryTotal === undefined ? {} : { count: libraryTotal })}
        >
          Library
        </TabsTrigger>
      </TabsList>
      <TabsContent
        value="board"
        forceMount
        className={`grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] ${pane}`}
      >
        <ProjectBoard projectId={project.id} key={project.id} />
      </TabsContent>
      <TabsContent value="library" forceMount className={`flex flex-col ${pane}`}>
        <ProjectLibrary project={project} state={library} key={project.id} />
      </TabsContent>
    </Tabs>
  );
};
