import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { ItemId } from '@/components/ui/ItemId';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { SessionGlyph } from '@/features/org/running/SessionGlyph';
import type { RunState } from '@/features/org/running/sessionTrees';
import { cx } from '@/lib/cx';

import { projectPlace } from '../library/agent/ProjectsTab';
import type { Project } from '../library/api/types';
import type { ProjectActivity } from './projectActivity';

export const shortPlace = (project: Project): string =>
  project.githubUrl?.replace(/^https:\/\/github\.com\//, '') ?? 'local';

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

export interface ProjectRowProps {
  readonly project: Project;
  readonly activity: ProjectActivity;
  readonly selected: boolean;
  readonly fresh: boolean;
  readonly onRemove: () => void;
  readonly href: string;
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

export const ProjectRow = ({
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
