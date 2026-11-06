import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';

import type { BadgeTone } from '@/components/ui/Badge';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { formatAge } from '@/features/org/running/runStates';
import { SessionGlyph } from '@/features/org/running/SessionGlyph';
import type { RunState } from '@/features/org/running/sessionTrees';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import { projectPlace } from '../library/agent/ProjectsTab';
import type { Project } from '../library/api/types';
import type { ProjectActivity } from './projectActivity';
import { shortPlace } from './ProjectRail';

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

/** How the pill reads: its tone, the state its mark shows (null for the clone's spinner) and its words. */
const pillOf = (
  project: Project,
  activity: ProjectActivity,
  fresh: boolean,
): { readonly tone: BadgeTone; readonly mark: RunState | null; readonly text: string } => {
  if (project.status === 'cloning') {
    return { tone: 'accent', mark: null, text: 'Cloning…' };
  }
  if (project.status === 'failed') {
    return { tone: 'warn', mark: 'stall', text: 'The clone failed' };
  }
  if (activity.state === 'need') {
    return { tone: 'warn', mark: 'need', text: 'Needs you' };
  }
  if (activity.state === 'run') {
    return {
      tone: 'accent',
      mark: 'run',
      text: `Running · ${plural(activity.working, 'session')}`,
    };
  }
  return fresh
    ? { tone: 'ok', mark: 'done', text: 'Ready' }
    : { tone: 'neutral', mark: 'idle', text: 'Idle' };
};

/** The pill beside the name: where the clone is, or what the project's sessions are doing. */
const StatusPill = ({
  project,
  activity,
  fresh,
}: {
  readonly project: Project;
  readonly activity: ProjectActivity;
  readonly fresh: boolean;
}): ReactElement => {
  const pill = pillOf(project, activity, fresh);
  return (
    <Badge tone={pill.tone} role="status">
      <span aria-hidden="true" className="flex">
        {pill.mark === null ? <Spinner size={10} /> : <SessionGlyph state={pill.mark} />}
      </span>
      {pill.text}
    </Badge>
  );
};

/** A control the hub cannot act on yet: shown disabled, with why on hover and focus. */
const NotYet = ({
  tip,
  children,
}: {
  readonly tip: string;
  readonly children: ReactElement;
}): ReactElement => (
  <Tooltip content={tip}>
    {/* a disabled button takes no pointer or focus, so the wrapper carries the tooltip */}
    <span tabIndex={0} className="inline-flex rounded-control">
      {children}
    </span>
  </Tooltip>
);

/**
 * One of the header's live counts, inline: the figure in mono with its words around it, as
 * "2 running" or "lead 14m".
 */
const Stat = ({
  tip,
  warn = false,
  before = '',
  figure,
  after = '',
}: {
  readonly tip: string;
  readonly warn?: boolean;
  readonly before?: string;
  readonly figure: ReactNode;
  readonly after?: string;
}): ReactElement => (
  <Tooltip content={tip}>
    <span tabIndex={0} className="whitespace-nowrap">
      {before === '' ? null : `${before} `}
      <b className={cx('font-mono font-semibold tabular-nums', warn ? 'text-warn' : 'text-fg')}>
        {figure}
      </b>
      {after === '' ? null : ` ${after}`}
    </span>
  </Tooltip>
);

/** "2 running · 1 needs a look · lead 14m": the project's live counts on one line. */
const Stats = ({ activity }: { readonly activity: ProjectActivity }): ReactElement => {
  const now = useNow();
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small leading-none text-dim">
      <Stat
        tip="Sessions in this project working now, or waiting on an agent they dispatched"
        figure={activity.working}
        after="running"
      />
      <Stat
        tip="Sessions waiting for your answer, failed or stalled"
        warn={activity.attention > 0}
        figure={activity.attention}
        after={activity.attention === 1 ? 'needs a look' : 'need a look'}
      />
      <Stat
        tip="How long the project lead's current run has been going"
        before="lead"
        figure={
          activity.leadSince === null ? 'none' : formatAge(now - Date.parse(activity.leadSince))
        }
      />
    </span>
  );
};

/** Open in Editor: the Editor section, once the workspace is there to open. */
const OpenInEditor = ({
  ready,
  onOpen,
}: {
  readonly ready: boolean;
  readonly onOpen: () => void;
}): ReactElement =>
  ready ? (
    <Tooltip content="Open this project in the Editor tab: VS Code on one of its worktrees">
      <Button variant="secondary" onClick={onOpen}>
        Open in Editor
      </Button>
    </Tooltip>
  ) : (
    <NotYet tip="Available when the workspace is ready">
      <Button variant="secondary" disabled>
        Open in Editor
      </Button>
    </NotYet>
  );

interface ProjectHeaderProps {
  readonly project: Project;
  readonly activity: ProjectActivity;
  /** Created on this visit and finished cloning: the pill says Ready until something runs. */
  readonly fresh: boolean;
  /** Opens the lead chat under the org flow and puts the cursor in its message box. */
  readonly onTalkToLead: () => void;
  /** Opens the Editor section; null while it shows, which hides Open in Editor. */
  readonly onOpenEditor: (() => void) | null;
  /** The project's section tabs, along the header's foot. */
  readonly sections: ReactNode;
}

/**
 * The selected project's header, across the whole project: its name, where its clone stands or
 * what its sessions are doing, where it lives, its live counts, the way to its sessions, its
 * description, and its section tabs along the foot.
 */
export const ProjectHeader = ({
  project,
  activity,
  fresh,
  onTalkToLead,
  onOpenEditor,
  sections,
}: ProjectHeaderProps): ReactElement => {
  const ready = project.status === 'ready';
  return (
    <div className="grid flex-none grid-cols-1 gap-2.5 border-b border-line-solid bg-rail px-4 pt-3 max-[520px]:px-3">
      {/*
        One wrapping row: the name, pill, place, the live counts, Sessions, Open in Editor and Talk
        to lead, wrapping where the width runs out; on a phone the name and pill, then the place
        with Sessions and Open in Editor, then Talk to lead. The lines are spaced by the items'
        own margins, as a row gap would also open under each break.
      */}
      <div className="-my-[5px] flex flex-wrap items-center gap-x-2.5 *:my-[5px]">
        <h1 className="m-0 text-title leading-[1.25] font-semibold tracking-[-0.015em]">
          {project.name}
        </h1>
        <StatusPill project={project} activity={activity} fresh={fresh} />
        <span aria-hidden="true" className="my-0! hidden h-0 basis-full max-[520px]:block" />
        <span
          className="min-w-0 truncate font-mono text-small leading-[1.3] text-dim"
          title={projectPlace(project)}
        >
          {shortPlace(project)}
        </span>
        <Stats activity={activity} />
        <span className="flex-1" />
        <Tooltip content="Every session, on the Sessions page. The count is this project’s sessions shown in its run tree.">
          <Link
            to="/sessions"
            className="inline-flex items-center gap-1.5 rounded-control p-2 text-ui leading-none font-medium whitespace-nowrap text-dim no-underline hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:text-fg focus-visible:outline-none"
          >
            <Icon name="session" size={15} />
            Sessions
            <em className="rounded-chip bg-surface-2 px-1.5 py-0.5 font-mono text-micro leading-none font-medium text-dim not-italic">
              {activity.sessions}
            </em>
          </Link>
        </Tooltip>
        {onOpenEditor === null ? null : <OpenInEditor ready={ready} onOpen={onOpenEditor} />}
        <span aria-hidden="true" className="my-0! hidden h-0 basis-full max-[520px]:block" />
        {ready ? (
          <Tooltip content="Opens the chat with the project lead under the org flow. With no lead yet, your first message there starts one.">
            <Button className="gap-[7px]" onClick={onTalkToLead}>
              <Icon name="chat" size={15} />
              Talk to lead
            </Button>
          </Tooltip>
        ) : (
          <NotYet
            tip={
              project.status === 'failed'
                ? 'The clone failed, so this project has no workspace to work in. Remove it and create it again with the corrected address.'
                : 'Available when the workspace is ready'
            }
          >
            <Button disabled className="gap-[7px]">
              <Icon name="chat" size={15} />
              Talk to lead
            </Button>
          </NotYet>
        )}
      </div>
      {project.description === '' ? null : (
        <p className="m-0 text-ui leading-[1.4] text-dim">{project.description}</p>
      )}
      <div className="-mx-4 max-[520px]:-mx-3">{sections}</div>
    </div>
  );
};
