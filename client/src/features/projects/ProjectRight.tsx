import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { ProjectBoard } from '@/features/board/ProjectBoard';

import type { Project } from '../library/api/types';

/**
 * The Overview's right column: the project's task board filling the column, with a link to the
 * whole Board at its foot. The column has no tabs or heading of its own: the project's section
 * tabs (Overview, Library, Credentials) sit in the header above it.
 */
export const ProjectRight = ({ project }: { readonly project: Project }): ReactElement => (
  <div className="flex min-h-0 flex-1 flex-col">
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
      <ProjectBoard projectId={project.id} key={project.id} />
    </div>
    <div className="flex flex-none border-t border-line px-4 py-2.5">
      <Link
        to="/board"
        className="text-label font-medium text-acc no-underline hover:text-acc-2 focus-visible:underline"
      >
        Open on Board
      </Link>
    </div>
  </div>
);
