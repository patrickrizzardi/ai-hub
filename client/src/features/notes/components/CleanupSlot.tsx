import type { ReactElement } from 'react';
import { Link, useNavigate } from 'react-router';

import { Button, buttonClasses } from '@/components/ui/Button';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';

import { useOpenCleanups, useRunningCleanup, useStartCleanup } from '../api/cleanups';
import type { BudgetRow } from '../api/types';
import type { Names } from '../logic/names';

/** The route to a session's chat. */
export const sessionPath = (sessionId: string): string => `/sessions?id=${sessionId}`;

/**
 * "Start a cleanup session" for an over-budget agent in a project, in the banner and on each over
 * row of the Budget tab (docs/mockups/notes.html). One cleanup runs per agent and project: once
 * one does, the button reads "Cleanup session running · Open" and opens it, and pressing Start when
 * the hub already has one answers with that session, which opens the same way. The proposal the
 * session makes reaches the Inbox.
 */
export const CleanupSlot = ({
  row,
  names,
}: {
  readonly row: BudgetRow;
  readonly names: Names;
}): ReactElement => {
  const navigate = useNavigate();
  const start = useStartCleanup();
  const running = useRunningCleanup(row.agentId, row.projectId);
  const open = useOpenCleanups();
  const agent = names.agent(row.agentId);
  const where = row.projectId === null ? 'with no project' : `in ${names.project(row.projectId)}`;

  if (running !== null) {
    return (
      <Link
        to={sessionPath(running.sessionId)}
        aria-label={`Cleanup session running · Open, for ${agent} ${where}`}
        className={buttonClasses('warn-outline', 'sm')}
      >
        <span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />
        Cleanup session running · Open
      </Link>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant="warn-outline"
        size="sm"
        disabled={start.isPending}
        aria-label={`Start a cleanup session for ${agent} ${where}`}
        onClick={() =>
          start.mutate(
            { agentId: row.agentId, projectId: row.projectId },
            {
              onSuccess: (started) => {
                if (started.alreadyRunning) {
                  inBackground(Promise.resolve(navigate(sessionPath(started.sessionId))));
                }
              },
            },
          )
        }
      >
        {start.isPending ? 'Starting…' : 'Start a cleanup session'}
      </Button>
      {start.isError ? (
        <span role="alert" className="text-label text-crit">
          Could not start: {describeFailure(start.error).message}
        </span>
      ) : null}
      {open.isError ? (
        <span role="status" className="text-label text-dim">
          Could not check for a running cleanup.
        </span>
      ) : null}
    </span>
  );
};
