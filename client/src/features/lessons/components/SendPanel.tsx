import type { LessonSend, LessonView } from '@shared/validation/Lesson';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Menu } from '@/components/ui/Menu';
import { Select } from '@/components/ui/Select';
import { TextArea } from '@/components/ui/TextArea';
import { cx } from '@/lib/cx';
import { formatAgo } from '@/lib/duration';
import { describeFailure } from '@/lib/failure';

import { Banner } from '../../inbox/components/DetailParts';
import { useAgents, useProjects } from '../../library/api/queries';
import type { Agent, Project } from '../../library/api/types';
import { useOrg } from '../../org/api/queries';
import { useAllSessions } from '../../sessions/api/queries';
import type { SessionView } from '../../sessions/api/types';
import type { ProjectChoice } from '../../sessions/logic/startSession';
import {
  defaultProject,
  NO_PROJECT,
  projectIdOf,
  projectOptions,
  projectsFor,
} from '../../sessions/logic/startSession';
import { Tag } from '../../plan/components/Atoms';
import { useSendLesson } from '../api/queries';
import { lessonMessage, recentSessions, topAgents } from '../logic/send';

/*
 * The Send to panel (docs/mockups/lessons-page.html `.send`): opens in place under a lesson's
 * fields, and sends the lesson to an agent through POST /lessons/:id/send. Three destinations: the
 * agent at the top of the org chart, in a new session with no project (preselected); one of the
 * owner's recent sessions; or a new session of any agent, in a project attached to it or in none.
 * The message is the lesson under a fixed opening line, and the owner may edit it. A pending,
 * parked or archived lesson is approved as it is sent, and Approve only approves it without
 * sending; an approved one only sends. With nowhere to send to, the panel says where to set an
 * agent up and only Approve only works.
 */

type Mode = 'top' | 'session' | 'new';

const modes: ReadonlyArray<{ readonly value: Mode; readonly label: string }> = [
  { value: 'top', label: 'Top agent' },
  { value: 'session', label: 'A session' },
  { value: 'new', label: 'New session' },
];

const Label = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span className="text-small leading-normal font-medium text-dim">{children}</span>
);

const Hint = ({
  className,
  children,
}: {
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement => (
  <p
    className={cx(
      'm-0 text-small leading-normal text-faint [&_b]:font-medium [&_b]:text-dim',
      className,
    )}
  >
    {children}
  </p>
);

/** The three destinations, as the mockup's `.seg`: a radio group the arrow keys move through. */
const ModeSwitch = ({
  mode,
  onMode,
}: {
  readonly mode: Mode;
  readonly onMode: (mode: Mode) => void;
}): ReactElement => {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined) {
      return;
    }
    event.preventDefault();
    const at = modes.findIndex((one) => one.value === mode);
    const next = (at + step + modes.length) % modes.length;
    const target = modes[next];
    if (target !== undefined) {
      onMode(target.value);
      refs.current[next]?.focus();
    }
  };
  return (
    <div
      role="radiogroup"
      aria-label="Send to"
      onKeyDown={onKeyDown}
      className="inline-flex w-fit gap-0.5 rounded-control bg-surface p-0.5 shadow-[inset_0_0_0_1px_var(--color-line)] max-[720px]:w-full"
    >
      {modes.map((one, index) => {
        const on = one.value === mode;
        return (
          <button
            key={one.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onMode(one.value)}
            className={cx(
              'inline-flex cursor-pointer items-center justify-center rounded-chip border-0 px-[11px] py-[7px] text-label leading-none font-medium whitespace-nowrap max-[720px]:min-h-9 max-[720px]:flex-1',
              on
                ? 'bg-hover text-fg shadow-[inset_0_0_0_1px_var(--color-line-strong)]'
                : 'bg-transparent text-dim hover:text-fg',
            )}
          >
            {one.label}
          </button>
        );
      })}
    </div>
  );
};

const AgentFace = ({
  agent,
  chevron,
}: {
  readonly agent: Agent;
  readonly chevron: boolean;
}): ReactElement => (
  <>
    <span className="grid min-w-0 flex-1 gap-0.5">
      <b className="text-row leading-[1.3] font-medium text-fg">{agent.name}</b>
      <span className="text-small leading-[1.4] text-dim">
        Top of your org chart: no agent leads it.
      </span>
    </span>
    <span className="flex gap-1 max-[720px]:order-3 max-[720px]:w-full">
      <Tag>{agent.defaultModel}</Tag>
      <Tag>effort {agent.defaultEffort}</Tag>
    </span>
    {chevron ? <Icon name="chevron" size={14} className="rotate-90 text-dim" /> : null}
  </>
);

const agentCard =
  'flex w-full flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-control border-0 bg-surface px-3 py-2.5 text-left ring-1 ring-line ring-inset';

/** The top agent: a card, which opens the list of them when more than one has no lead. */
const TopAgent = ({
  tops,
  picked,
  onPick,
}: {
  readonly tops: ReadonlyArray<Agent>;
  readonly picked: Agent;
  readonly onPick: (id: number) => void;
}): ReactElement =>
  tops.length === 1 ? (
    <div className={agentCard}>
      <AgentFace agent={picked} chevron={false} />
    </div>
  ) : (
    <Menu
      aria-label="Agents with no lead"
      trigger={
        <button
          type="button"
          aria-haspopup="menu"
          aria-label={`Top agent: ${picked.name}`}
          className={cx(agentCard, 'cursor-pointer hover:bg-surface-2')}
        >
          <AgentFace agent={picked} chevron />
        </button>
      }
      items={tops.map((agent) => ({
        label: agent.name,
        detail: agent.defaultModel,
        checked: agent.id === picked.id,
        onSelect: () => onPick(agent.id),
      }))}
    />
  );

const SessionRow = ({
  session,
  on,
  agent,
  project,
  now,
  onPick,
}: {
  readonly session: SessionView;
  readonly on: boolean;
  readonly agent: string;
  readonly project: string;
  readonly now: number;
  readonly onPick: () => void;
}): ReactElement => (
  <button
    type="button"
    role="radio"
    aria-checked={on}
    onClick={onPick}
    className={cx(
      'grid w-full cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 border-0 border-b border-line px-3 py-2 text-left last:border-b-0 max-[720px]:py-2.5',
      on ? 'bg-hover shadow-[inset_2px_0_0_var(--color-acc)]' : 'bg-transparent hover:bg-surface-2',
    )}
  >
    <span
      aria-hidden="true"
      className={cx(
        'row-span-2 size-3 rounded-round',
        on
          ? 'shadow-[inset_0_0_0_3.5px_var(--color-acc)]'
          : 'shadow-[inset_0_0_0_1.5px_var(--color-line-strong)]',
      )}
    />
    <span className="min-w-0 overflow-hidden text-ui leading-[1.35] font-medium text-ellipsis whitespace-nowrap text-fg">
      {session.title ?? 'Untitled session'}
    </span>
    <span className="col-start-3 row-start-1 font-mono text-meta leading-none text-faint">
      {formatAgo(now - Date.parse(session.lastRunAt ?? session.updatedAt))}
    </span>
    <span className="col-start-2 flex items-center gap-1.5 text-small text-dim">
      <span
        aria-hidden="true"
        className={cx(
          'size-1.5 flex-none rounded-round',
          session.state === 'idle' ? 'bg-st-cancelled' : 'animate-pulse-dot bg-st-in-progress',
        )}
      />
      {agent} · {project}
    </span>
  </button>
);

/** "a", "a and b", "a, b and c". */
const listed = (names: ReadonlyArray<string>): string =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

/** Where the panel sends, from the destination picked and what is chosen in it; null until ready. */
const targetOf = (
  mode: Mode,
  picks: {
    readonly top: Agent | undefined;
    readonly sessionId: string | null;
    readonly agent: Agent | undefined;
    readonly project: ProjectChoice;
  },
): LessonSend['target'] | null => {
  if (mode === 'top') {
    return picks.top === undefined ? null : { agentId: picks.top.id, projectId: null };
  }
  if (mode === 'session') {
    return picks.sessionId === null ? null : { sessionId: picks.sessionId };
  }
  if (picks.agent === undefined || picks.project === undefined) {
    return null;
  }
  return {
    agentId: picks.agent.id,
    projectId: picks.project === NO_PROJECT ? null : picks.project,
  };
};

const NothingToSend = (): ReactElement => (
  <div
    role="alert"
    className="grid gap-1.5 rounded-control bg-warn-wash px-3 py-2.5 text-ui leading-[1.55] text-prose shadow-[inset_0_0_0_1px_var(--color-warn-hair)] [&_b]:font-semibold [&_b]:text-warn"
  >
    <p className="m-0">
      <b>Nothing to send this to yet.</b> Your org chart has no agents, you have no sessions, and
      none of your agents is attached to a project.
    </p>
    <p className="m-0">
      Attach an agent to a project in the Library, on the agent&apos;s Projects tab, then come back
      and send it. To make the change yourself, approve it only.
    </p>
    <p className="m-0">
      <Link
        to="/library?section=agents"
        className="inline-flex items-center gap-[5px] text-label text-acc no-underline hover:text-acc-2"
      >
        Agents in the Library
        <Icon name="external" size={13} />
      </Link>
    </p>
  </div>
);

const TopPane = ({
  tops,
  top,
  onPick,
}: {
  readonly tops: ReadonlyArray<Agent>;
  readonly top: Agent | undefined;
  readonly onPick: (id: number) => void;
}): ReactElement => (
  <div className="grid gap-2">
    {top === undefined ? (
      <Hint>Your org chart has no agents yet. Pick a session, or start a new one.</Hint>
    ) : (
      <>
        <TopAgent tops={tops} picked={top} onPick={onPick} />
        <Hint>
          Starts a new session of <b>{top.name}</b> with no project; it picks the project for each
          agent it dispatches. When more than one agent has no lead, the list holds each of them.
        </Hint>
      </>
    )}
  </div>
);

const SessionPane = ({
  recent,
  picked,
  onPick,
  agents,
  projects,
}: {
  readonly recent: ReadonlyArray<SessionView>;
  readonly picked: string | null;
  readonly onPick: (id: string) => void;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly projects: ReadonlyArray<Project>;
}): ReactElement => {
  const now = Date.now();
  const agentName = (id: number | null): string =>
    agents?.find((agent) => agent.id === id)?.name ?? 'a deleted agent';
  const projectName = (session: SessionView): string =>
    session.projectId === null
      ? 'No project'
      : (projects.find((one) => one.id === session.projectId)?.name ?? 'a deleted project');
  return (
    <div className="grid gap-2">
      <Label>Your recent sessions</Label>
      {recent.length === 0 ? (
        <Hint>You have no sessions yet. Send it to the top agent, or start a new one.</Hint>
      ) : (
        <>
          <div
            role="radiogroup"
            aria-label="Session"
            className="grid overflow-hidden rounded-control bg-surface shadow-[inset_0_0_0_1px_var(--color-line)]"
          >
            {recent.map((session) => (
              <SessionRow
                key={session.id}
                session={session}
                on={session.id === picked}
                agent={agentName(session.agentId)}
                project={projectName(session)}
                now={now}
                onPick={() => onPick(session.id)}
              />
            ))}
          </div>
          <Hint>
            Your five most recent, newest first. The message goes in as your next message there; a
            running or paused session shows it queued, as it does any message you send.
          </Hint>
        </>
      )}
    </div>
  );
};

const NewPane = ({
  agents,
  agent,
  available,
  project,
  onAgent,
  onProject,
}: {
  readonly agents: ReadonlyArray<Agent>;
  readonly agent: Agent | undefined;
  readonly available: ReadonlyArray<Project>;
  readonly project: string;
  readonly onAgent: (id: number) => void;
  readonly onProject: (value: string) => void;
}): ReactElement => (
  <div className="grid gap-2">
    <div className="grid grid-cols-2 gap-2.5 max-[720px]:grid-cols-1">
      <div className="grid gap-[7px]">
        <Label>Agent</Label>
        <Select
          look="compact"
          aria-label="Agent"
          className="w-full justify-between"
          options={agents.map((one) => ({ value: String(one.id), label: one.name }))}
          value={agent === undefined ? undefined : String(agent.id)}
          onValueChange={(value) => onAgent(Number(value))}
          placeholder="Pick an agent"
        />
      </div>
      <div className="grid gap-[7px]">
        <Label>Project</Label>
        <Select
          look="compact"
          aria-label="Project"
          className="w-full justify-between"
          options={projectOptions(available)}
          value={project === '' ? undefined : project}
          onValueChange={onProject}
          placeholder="Pick a project"
        />
      </div>
    </div>
    {agent === undefined ? null : (
      <Hint>
        The project list holds the projects <b>{agent.name}</b> is attached to
        {available.length === 0 ? ' (none yet)' : ` (${listed(available.map((one) => one.name))})`},
        and No project.
      </Hint>
    )}
  </div>
);

const actionButton = 'max-[720px]:min-h-10 max-[720px]:flex-1';

const Footer = ({
  approved,
  busy,
  ready,
  onClose,
  onApproveOnly,
}: {
  readonly approved: boolean;
  readonly busy: boolean;
  /** Whether Send can go: somewhere picked and a message written. */
  readonly ready: boolean;
  readonly onClose: () => void;
  readonly onApproveOnly: (() => void) | null;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
    <Hint className="min-w-[220px] flex-1 max-[720px]:min-w-0">
      {approved
        ? 'Already approved: this only sends.'
        : 'Approve only: for a change you make by hand. Send it later from the lesson.'}
    </Hint>
    <span className="ml-auto flex gap-1.5 max-[720px]:ml-0 max-[720px]:w-full max-[720px]:flex-wrap">
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={onClose}
        className={actionButton}
      >
        Cancel
      </Button>
      {onApproveOnly === null ? null : (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={onApproveOnly}
          className={actionButton}
        >
          Approve only
        </Button>
      )}
      <Button
        type="submit"
        size="sm"
        disabled={busy || !ready}
        className="max-[720px]:order-first max-[720px]:min-h-10 max-[720px]:basis-full"
      >
        <Icon name="send" size={13} />
        {approved ? 'Send' : 'Approve and send'}
      </Button>
    </span>
  </div>
);

/**
 * Everything the panel can send to, from the reads the hub's pages already share: the agents (by
 * name), the projects, the top agents of the org chart and the owner's recent sessions. Nowhere is
 * the design's empty case: no agent on the chart, no session, and no agent attached to a project.
 */
const useDestinations = (): {
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly sorted: ReadonlyArray<Agent>;
  readonly projects: ReadonlyArray<Project>;
  readonly tops: ReadonlyArray<Agent>;
  readonly recent: ReadonlyArray<SessionView>;
  readonly nowhere: boolean;
} => {
  const agents = useAgents().data;
  const projects = useProjects().data ?? [];
  const chart = useOrg().data;
  const sessions = useAllSessions().data;
  const tops = topAgents(chart, agents);
  const recent = recentSessions(sessions);
  const attached = (agents ?? []).some((agent) => agent.projectIds.length > 0);
  return {
    agents,
    sorted: [...(agents ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    projects,
    tops,
    recent,
    nowhere: tops.length === 0 && recent.length === 0 && !attached,
  };
};

interface SendPanelProps {
  readonly lesson: LessonView;
  /** The plan the lesson came from, as the message names it: "#212 Lessons store". */
  readonly plan: string;
  readonly onClose: () => void;
  /** Approves without sending; null once the lesson is approved. */
  readonly onApproveOnly: (() => void) | null;
  /** A move of the lesson is on its way (Approve only). */
  readonly moving: boolean;
}

export const SendPanel = ({
  lesson,
  plan,
  onClose,
  onApproveOnly,
  moving,
}: SendPanelProps): ReactElement => {
  const { agents, sorted, projects, tops, recent, nowhere } = useDestinations();
  const send = useSendLesson();

  // until the owner picks, the first destination there is something in, the top agent first
  const [chosen, setMode] = useState<Mode | null>(null);
  const [topId, setTopId] = useState<number | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [newAgentId, setNewAgentId] = useState<number | null>(null);
  const [projectValue, setProjectValue] = useState<string | null>(null);
  const [message, setMessage] = useState(() => lessonMessage(lesson, plan));
  const [problem, setProblem] = useState<string | null>(null);

  const top = tops.find((agent) => agent.id === topId) ?? tops[0];
  const fallback: Mode = recent.length > 0 ? 'session' : 'new';
  const mode = chosen ?? (top === undefined ? fallback : 'top');
  const newAgent = sorted.find((agent) => agent.id === newAgentId) ?? top ?? sorted[0];
  const available = projectsFor(newAgent, projects);
  const project = projectValue ?? defaultProject(available, undefined);
  const target = targetOf(mode, {
    top,
    sessionId,
    agent: newAgent,
    project: projectIdOf(project),
  });

  const submit = (): void => {
    if (target === null) {
      return;
    }
    setProblem(null);
    send.mutate(
      { lesson, target, message: message.trim() },
      {
        onSuccess: onClose,
        onError: (error) => setProblem(describeFailure(error).message),
      },
    );
  };

  return (
    <form
      aria-label="Send to an agent"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="grid gap-3 rounded-control bg-region p-3.5 shadow-[inset_0_0_0_1px_var(--color-line-strong)] max-[720px]:-mx-1 max-[720px]:p-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h4 className="m-0 text-ui leading-[1.3] font-semibold text-fg">Send to</h4>
        <span className="text-small text-faint">
          The agent makes the change and reports back. You mark it applied.
        </span>
      </div>
      {nowhere ? (
        <NothingToSend />
      ) : (
        <>
          <ModeSwitch mode={mode} onMode={setMode} />
          {mode === 'top' ? <TopPane tops={tops} top={top} onPick={setTopId} /> : null}
          {mode === 'session' ? (
            <SessionPane
              recent={recent}
              picked={sessionId}
              onPick={setSessionId}
              agents={agents}
              projects={projects}
            />
          ) : null}
          {mode === 'new' ? (
            <NewPane
              agents={sorted}
              agent={newAgent}
              available={available}
              project={project}
              onAgent={(id) => {
                setNewAgentId(id);
                setProjectValue(null);
              }}
              onProject={setProjectValue}
            />
          ) : null}
          <div className="grid gap-[7px]">
            <Label>Message</Label>
            <TextArea
              aria-label="Message"
              prose
              minHeight={268}
              maxHeight={720}
              spellCheck
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              className="text-ui leading-[1.55] text-prose"
            />
          </div>
        </>
      )}
      {problem === null ? null : (
        <Banner tone="warn" role="alert">
          {problem}
        </Banner>
      )}
      <Footer
        approved={lesson.status === 'approved'}
        busy={send.isPending || moving}
        ready={!nowhere && target !== null && message.trim() !== ''}
        onClose={onClose}
        onApproveOnly={onApproveOnly}
      />
    </form>
  );
};
