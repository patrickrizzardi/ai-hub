import type { TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';

import type { Running } from '@/features/org/running/useRunning';

import { useBoard } from '../board/api/queries';
import { ProjectBoard } from '../board/ProjectBoard';
import type { Project } from '../library/api/types';
import { ActivityDock } from './ActivityDock';
import { CardSessionLink } from './CardSessionLink';
import type { PlanPick } from './planRail';
import { allPlans, entryFor, idsOf, railEntries } from './planRail';
import { PlansRail } from './PlansRail';
import { sectionPath } from './sections';

/**
 * The Overview of a ready project (the approved design is docs/mockups/project-overview.html): its
 * plans down the left, its board filling the middle narrowed to the plan picked, the open card's
 * panel in a drawer over the board, and the project's sessions in a dock along the foot. In a
 * narrow Overview the plans become a row above the board.
 *
 * `running` is the page's one running state; the rail's state lines, the card panel's session link
 * and the dock all read it.
 */
export const ProjectOverview = ({
  project,
  running,
}: {
  readonly project: Project;
  readonly running: Running;
}): ReactElement => {
  const board = useBoard({ kind: 'project', projectId: project.id });
  const [pick, setPick] = useState<PlanPick>(allPlans);
  const entries = useMemo(
    () => (board.data === undefined ? undefined : railEntries(board.data, running.sessions)),
    [board.data, running.sessions],
  );
  const entry = entries === undefined ? undefined : entryFor(entries, pick);
  const only = useMemo(() => (entry === undefined ? null : idsOf(entry)), [entry]);
  const sessionLink = (task: TaskView): ReactElement => (
    <CardSessionLink task={task} projectId={project.id} running={running} />
  );
  const planPicked = entry?.pick.kind === 'plan';
  return (
    <div className="@container/overview flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col @min-[1000px]/overview:flex-row">
        <PlansRail
          entries={entries}
          pickedKey={entry?.key ?? 'all'}
          onPick={(next) => setPick(next.pick)}
        />
        <section
          aria-label={`${project.name} board`}
          className="flex min-h-0 min-w-0 flex-1 flex-col bg-bg max-[1040px]:h-[640px] max-[1040px]:flex-none max-[760px]:h-auto max-[760px]:min-h-[480px]"
        >
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 px-5 pt-3.5 pb-1 max-[760px]:px-4">
            <h2 className="m-0 text-heading font-semibold">{entry?.name ?? 'All plans'}</h2>
            {entry === undefined ? null : (
              <span className="text-small text-dim">
                {entry.progress.done} of {entry.progress.total} cards done
              </span>
            )}
            <Link
              to={`${sectionPath(project.id, 'plan')}${
                entry?.pick.kind === 'plan' ? `?item=plan-${entry.pick.id}` : ''
              }`}
              className="ml-auto text-small text-acc no-underline hover:text-acc-2 focus-visible:underline"
            >
              {planPicked ? 'Open plan' : 'Open plans'}
            </Link>
          </div>
          <div className="min-h-0 flex-1 max-[760px]:h-[640px] max-[760px]:flex-none">
            <ProjectBoard projectId={project.id} only={only} sessionLink={sessionLink} />
          </div>
        </section>
      </div>
      <ActivityDock
        projectId={project.id}
        running={running}
        cards={board.data?.tasks ?? []}
        plans={board.data?.plans ?? []}
      />
    </div>
  );
};
