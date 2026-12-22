import type { ReactElement, ReactNode } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { usePauseAll } from '@/features/pauseAll/api/pauseAll';
import { KeyValueList } from '@/components/ui/KeyValueList';
import { ListBox, ListItem } from '@/components/ui/ListItem';
import { stepLine } from '@/features/sessions/logic/present';
import { useNow } from '@/lib/clock';
import { formatAgo, formatUsdMicros } from '@/lib/duration';

import { GroupLabel, Header } from '../SideHeader';
import { ObservingVia, useObserverFacts, watchesText } from './observing';
import { formatAge, stateInfo } from './runStates';
import { SessionGlyph } from './SessionGlyph';
import type { RunState } from './sessionTrees';
import type { Running, RunningSession } from './useRunning';
import { pathTo } from './useRunning';

/** The badge tone each state's name is shown in. */
const stateTones: Record<RunState, 'accent' | 'warn' | 'teal' | 'neutral' | 'ok'> = {
  run: 'accent',
  need: 'warn',
  wait: 'teal',
  idle: 'neutral',
  done: 'ok',
  fail: 'neutral',
  stall: 'warn',
  stop: 'neutral',
};

const severity: Partial<Record<RunState, number>> = { fail: 3, need: 2, stall: 1 };

/** Why a session is on the "Needs a look" list, in a few words. */
const whyText = (node: RunningSession, now: number): string => {
  if (node.state === 'need') {
    return 'Waiting for your reply';
  }
  if (node.state === 'fail') {
    return stepLine(node.session, now, undefined, 0);
  }
  return 'Stalled: the hub stopped it';
};

/* The page's summary while nothing is picked: sessions that want a look, and how many are in each state. */
const Summary = ({
  running,
  onSelect,
}: {
  readonly running: Running;
  readonly onSelect: (id: string) => void;
}): ReactElement => {
  const now = useNow();
  const { data: pauseAll } = usePauseAll();
  const nodes = [...running.sessions.values()];
  const runningIds = new Set(pauseAll?.runningIds);
  const runningNodes = nodes.filter((node) => runningIds.has(node.id));
  const looks = nodes
    .filter((node) => severity[node.state] !== undefined)
    .sort((a, b) => (severity[b.state] ?? 0) - (severity[a.state] ?? 0));
  const agents = new Set(runningNodes.map((node) => node.session.agentId));
  const projects = new Set(runningNodes.flatMap((node) => node.projectId ?? []));
  const counts = new Map<RunState, number>();
  for (const node of nodes) {
    counts.set(node.state, (counts.get(node.state) ?? 0) + 1);
  }
  return (
    <>
      <Header title="Running now">
        {pauseAll === undefined ? null : (
          <>
            {pauseAll.running} {pauseAll.running === 1 ? 'session' : 'sessions'} across{' '}
            {projects.size} {projects.size === 1 ? 'project' : 'projects'}, from {agents.size}{' '}
            {agents.size === 1 ? 'agent' : 'agents'}.{' '}
          </>
        )}
        Select a session in the chart for its detail.
      </Header>
      <div className="min-h-0 flex-1 overflow-auto pb-3">
        <GroupLabel label="Needs a look" count={looks.length} />
        {looks.length === 0 ? (
          <p className="m-0 px-3.5 py-1 text-label text-faint">Nothing needs you right now.</p>
        ) : (
          <ListBox aria-label="Needs a look" className="flex-none overflow-visible">
            {looks.map((node) => (
              <ListItem
                key={node.id}
                leading={<SessionGlyph state={node.state} />}
                title={node.agentName}
                meta={`${running.projectName(node.projectId)} · ${whyText(node, now)}`}
                trailing={formatAge(now - Date.parse(node.session.createdAt))}
                onSelect={() => onSelect(node.id)}
              />
            ))}
          </ListBox>
        )}
        <GroupLabel label="By state" count={nodes.length} />
        <div className="px-3.5 pt-1">
          <KeyValueList
            items={(Object.keys(stateInfo) as Array<RunState>).map((state) => ({
              label: (
                <span className="inline-flex items-center gap-[7px]">
                  <SessionGlyph state={state} />
                  {stateInfo[state].label}
                </span>
              ),
              value: counts.get(state) ?? 0,
            }))}
          />
        </div>
      </div>
    </>
  );
};

const storyOf = (node: RunningSession, dispatcher: string, now: number): string => {
  const step = stepLine(node.session, now, undefined, 0);
  const endings: Partial<Record<RunState, string>> = {
    need: ' Only you can answer, so it waits.',
    wait: ' Nothing is needed from you.',
    done: ` A debrief went up to ${dispatcher}.`,
    fail: ` A failure debrief went up to ${dispatcher}.`,
  };
  return `${step}.${endings[node.state] ?? ''}`;
};

/* The picked session: what it is, who reached it, its path back to the lead, and a way into its conversation. */
const Detail = ({
  running,
  node,
}: {
  readonly running: Running;
  readonly node: RunningSession;
}): ReactElement => {
  const now = useNow();
  const { sessions } = running;
  const parent = node.parentId === null ? undefined : sessions.get(node.parentId);
  const dispatcher = parent?.agentName ?? 'whatever dispatched it';
  const chain = [...pathTo(node.id, sessions)].reverse().map((id) => sessions.get(id)?.agentName);
  const { session } = node;
  const observing = useObserverFacts(running, node);
  let reached: ReactNode = 'You';
  if (observing !== null) {
    reached = <ObservingVia facts={observing} />;
  } else if (node.via !== null) {
    reached = `${node.via === 'consult' ? 'Consult' : 'Delegate'} from ${dispatcher}`;
  } else if (node.dispatched) {
    reached = 'Another project, or an agent with none';
  }
  const fill =
    session.contextTokens === null || session.contextWindow === null || session.contextWindow === 0
      ? null
      : `${Math.round((session.contextTokens / session.contextWindow) * 100)}%`;
  return (
    <>
      <Header
        title={node.agentName}
        chips={
          <>
            <Badge tone={stateTones[node.state]}>{stateInfo[node.state].label}</Badge>
            {observing === null ? null : <Badge>observer</Badge>}
            <Badge mono>{running.projectName(node.projectId)}</Badge>
          </>
        }
        meta={<span title={session.id}>session {session.id.slice(0, 8)}</span>}
      >
        {storyOf(node, dispatcher, now)}
      </Header>
      <div className="min-h-0 flex-1 overflow-auto px-3.5 py-3">
        <KeyValueList
          items={[
            {
              label: 'Task',
              value: <span className="font-sans">{session.title ?? 'Untitled'}</span>,
            },
            { label: 'Started', value: formatAgo(now - Date.parse(session.createdAt)) },
            { label: 'Via', value: <span className="font-sans">{reached}</span> },
            {
              label: 'Path',
              value: (
                <span className="font-sans">
                  {observing === null ? chain.join(' → ') : watchesText(observing)}
                </span>
              ),
            },
            {
              label: 'Cost',
              value: node.ownCostMicros === null ? '—' : formatUsdMicros(node.ownCostMicros),
            },
            { label: 'Context', value: fill ?? '—' },
            { label: 'Runs', value: session.runCount },
          ]}
        />
        <p className="mt-4 mb-0">
          <Link
            to={`/sessions?id=${session.id}`}
            className="text-label whitespace-nowrap text-acc hover:text-acc-2"
          >
            Open in Sessions →
          </Link>
        </p>
      </div>
    </>
  );
};

/**
 * The column beside the Running canvas. With nothing picked: how many sessions run, the ones that
 * want a look, and a count per state. With one picked: its detail and a way into its conversation.
 */
export const RunningSide = ({
  running,
  selectedId,
  onSelect,
}: {
  readonly running: Running;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}): ReactElement => {
  const node = selectedId === null ? undefined : running.sessions.get(selectedId);
  return node === undefined ? (
    <Summary running={running} onSelect={onSelect} />
  ) : (
    <Detail running={running} node={node} />
  );
};
