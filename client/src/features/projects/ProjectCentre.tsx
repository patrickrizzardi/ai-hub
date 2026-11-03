import type { ReactElement, Ref, RefObject } from 'react';
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import type { CanvasApi } from '@/components/canvas/Canvas';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { LineLegend } from '@/features/org/LineKey';
import { NODE_H, NODE_W } from '@/features/org/running/layout';
import { RunningBody } from '@/features/org/running/RunningView';
import type { Running, RunningSession } from '@/features/org/running/useRunning';
import { pathTo, useRunning } from '@/features/org/running/useRunning';
import { useAllSessions, useSessionTree } from '@/features/sessions/api/queries';
import type { SessionTreeEntry, SessionView } from '@/features/sessions/api/types';
import { createLiveStore } from '@/features/sessions/logic/liveStore';
import { useSessionActions } from '@/features/sessions/useSessionActions';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { formatAgo } from '@/lib/duration';

import { useAgents } from '../library/api/queries';
import type { Agent, Project } from '../library/api/types';
import { AgentsInLibraryLink } from '../library/components/AgentsInLibraryLink';
import { ActivitySide } from './ActivitySide';
import type { CentreSelection } from './LeadChat';
import { LeadChat, sessionsLink, StartChat } from './LeadChat';

/** What the page's header can ask of the centre column. */
export interface ProjectCentreApi {
  /**
   * Opens the lead chat on the lead and puts the cursor in its message box; with no lead yet,
   * opens it on the first message that starts one.
   */
  readonly talkToLead: () => void;
}

interface ProjectCentreProps {
  /** The selected project; always 'ready' (a cloning or failed one shows its clone state instead). */
  readonly project: Project;
  readonly ref?: Ref<ProjectCentreApi>;
}

/** The chat's height before the column has been measured, and in a test, which has no layout. */
const fallbackHeight = 360;
/** The chart keeps at least this much of the column above the chat. */
const chartFloor = 160;
/** From this width of the centre column the Activity list sits beside the chat. */
const activityFrom = 1120;

/** The lead whose run is the freshest: the one the chat opens on while nothing is picked. */
const newestLead = (running: Running): RunningSession | undefined =>
  running.trees
    .flatMap((tree) => running.sessions.get(tree.leadId) ?? [])
    .sort((a, b) =>
      (b.session.lastRunAt ?? b.session.createdAt).localeCompare(
        a.session.lastRunAt ?? a.session.createdAt,
      ),
    )[0];

/** What the chart's place shows while nothing has run here in the last half hour. */
const NothingRunning = ({
  project,
  onTalkToLead,
}: {
  readonly project: Project;
  readonly onTalkToLead: () => void;
}): ReactElement => {
  const now = useNow();
  const navigate = useNavigate();
  const all = useAllSessions();
  const agents = useAgents();
  const agentName = (id: number | null): string =>
    agents.data?.find((agent) => agent.id === id)?.name ?? 'an agent';
  const [last] = (all.data ?? [])
    .filter((session) => session.projectId === project.id && session.lastRunAt !== null)
    .sort((a, b) => (b.lastRunAt ?? '').localeCompare(a.lastRunAt ?? ''));
  const attached = (agents.data ?? []).filter((agent) => agent.projectIds.includes(project.id));
  const lastLine =
    last === undefined
      ? 'No session has run here yet.'
      : `The last session ran ${formatAgo(now - Date.parse(last.lastRunAt ?? ''))}: ${agentName(last.agentId)} on “${last.title ?? 'Untitled session'}”.`;
  // while the agents list loads nothing is said about who is attached
  const none = agents.data !== undefined && attached.length === 0;
  let attachedLine = '';
  if (none) {
    attachedLine =
      ' No agent is attached to it yet, so none can lead here: attach one on its Projects tab in the Library first.';
  } else if (attached.length > 0) {
    attachedLine = ` ${attached.length === 1 ? '1 agent is' : `${attached.length} agents are`} attached (${attached.map((agent) => agent.name).join(', ')}) and can lead here.`;
  }
  return (
    <EmptyState
      className="min-h-60 flex-1 bg-region"
      title={`Nothing is running in ${project.name}`}
      description={`${lastLine}${attachedLine} Message the project lead to start work, and its tree draws here as it dispatches.`}
      action={
        <span className="flex flex-wrap items-center justify-center gap-2">
          {none ? <AgentsInLibraryLink /> : null}
          <Button onClick={onTalkToLead}>Talk to lead</Button>
          {last === undefined ? null : (
            <Button
              variant="secondary"
              onClick={() => inBackground(Promise.resolve(navigate(sessionsLink(last.id))))}
            >
              Open the last session
            </Button>
          )}
        </span>
      }
    />
  );
};

/** The session picked, while it is still drawn, or else the newest lead, and the lead of its tree. */
const selectionOf = (
  running: Running,
  picked: string | null,
): {
  readonly pickedId: string | null;
  readonly node: RunningSession | undefined;
  readonly leadId: string | null;
} => {
  const pickedId = picked !== null && running.sessions.has(picked) ? picked : null;
  const node = pickedId === null ? newestLead(running) : running.sessions.get(pickedId);
  const tree =
    node === undefined
      ? undefined
      : running.trees.find((candidate) =>
          candidate.nodes.some((member) => member.session.id === node.id),
        );
  return { pickedId, node, leadId: tree?.leadId ?? null };
};

const describe = (
  running: Running,
  node: RunningSession | undefined,
  entries: ReadonlyArray<SessionTreeEntry> | undefined,
  agents: ReadonlyArray<Agent> | undefined,
): CentreSelection | null =>
  node === undefined
    ? null
    : {
        node,
        session: entries?.find((entry) => entry.id === node.id) ?? node.session,
        chain: [...pathTo(node.id, running.sessions)]
          .reverse()
          .flatMap((id) => running.sessions.get(id) ?? []),
        model: agents?.find((agent) => agent.id === node.session.agentId)?.defaultModel ?? null,
      };

/**
 * The chat's height: dragged by its grip, starting taller where Activity sits beside it so its
 * tree and a stream both fit, and never so tall the chart above drops below its floor.
 */
const useChatHeight = (
  column: RefObject<HTMLElement | null>,
): {
  readonly height: number;
  readonly maxHeight: number;
  readonly onResize: (h: number) => void;
} => {
  const [height, setHeight] = useState<number | null>(null);
  const [columnHeight, setColumnHeight] = useState(0);
  useLayoutEffect(() => {
    const box = column.current;
    if (box === null) {
      return undefined;
    }
    const measure = (): void => {
      const { clientWidth, clientHeight } = box;
      setColumnHeight(clientHeight);
      if (clientHeight > 0) {
        const start = Math.min(clientWidth >= activityFrom ? 520 : 360, clientHeight * 0.4);
        setHeight((held) => held ?? Math.round(Math.max(250, start)));
      }
    };
    measure();
    if (typeof ResizeObserver !== 'function') {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return (): void => observer.disconnect();
  }, [column]);
  const maxHeight = columnHeight - chartFloor;
  // a window made shorter since the chat was sized squeezes the chat, not the chart
  const bounded = Math.min(height ?? fallbackHeight, maxHeight > 0 ? maxHeight : Infinity);
  return { height: Math.max(200, bounded), maxHeight, onResize: setHeight };
};

/**
 * The centre column under the project header: the project's run tree on the shared canvas (the
 * Org page's Running view, with only this project's sessions), the chat docked under it, and,
 * where the column is at least 1120 px wide, the Activity list beside the chat. The chat opens on
 * the project's lead; picking a session on the chart or in Activity opens that session in both.
 * With nothing running, the chart's place says so and Talk to lead starts a session here.
 */
export const ProjectCentre = ({ project, ref }: ProjectCentreProps): ReactElement => {
  const running = useRunning(project.id, { chiefs: false });
  const agents = useAgents();
  const [store] = useState(createLiveStore);
  const canvas = useRef<CanvasApi>(null);
  const column = useRef<HTMLElement>(null);
  // a session picked on the chart or in Activity; null follows the newest lead
  const [picked, setPicked] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(true);
  const [drafting, setDrafting] = useState(false);
  const [focusCall, setFocusCall] = useState(0);
  const size = useChatHeight(column);

  const { pickedId, node, leadId } = selectionOf(running, picked);
  const entries = useSessionTree(leadId).data;
  const selection = describe(running, node, entries, agents.data);
  const follow = useMemo(() => [...running.sessions.keys()], [running.sessions]);
  const hasTree = running.trees.length > 0;
  const starting = drafting && !hasTree;
  const actions = useSessionActions({ store, follow, entries, draftId: starting ? 1 : null });

  const select = (id: string): void => {
    setPicked(id);
    setChatOpen(true);
  };
  // a row in Activity flies the camera to its session; a click on the chart already has it in view
  const jumpTo = (id: string): void => {
    select(id);
    const box = running.layout.boxes[id];
    if (box !== undefined) {
      canvas.current?.centreOn(box.x + NODE_W / 2, box.y + NODE_H / 2);
    }
  };
  const talkToLead = (): void => {
    if (hasTree) {
      setPicked(leadId);
      setChatOpen(true);
    } else {
      setDrafting(true);
    }
    setFocusCall((call) => call + 1);
  };
  useImperativeHandle(ref, () => ({ talkToLead }));

  const agentName = (session: SessionView): string =>
    running.sessions.get(session.id)?.agentName ??
    agents.data?.find((agent) => agent.id === session.agentId)?.name ??
    'agent';
  const frame = { ...size, focusCall, className: 'h-full @min-[1120px]/centre:mr-[480px]' };

  let chat: ReactElement | null = null;
  if (starting) {
    chat = (
      <StartChat
        {...frame}
        project={project}
        actions={actions}
        onStarted={(id) => {
          setDrafting(false);
          select(id);
        }}
        onClose={() => setDrafting(false)}
      />
    );
  } else if (chatOpen && selection !== null) {
    chat = (
      <LeadChat
        {...frame}
        {...selection}
        tree={entries ?? []}
        store={store}
        actions={actions}
        agentName={agentName}
        onSelect={select}
        onClose={() => setChatOpen(false)}
      />
    );
  }

  return (
    <section
      ref={column}
      aria-label="Org flow"
      className="@container/centre flex min-h-0 flex-1 flex-col"
    >
      {running.status === 'ready' && !hasTree ? (
        <NothingRunning project={project} onTalkToLead={talkToLead} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col max-[1040px]:h-[442px] max-[1040px]:flex-none">
          <LineLegend hint="Click a session to open it in the chat" />
          <div className="relative min-h-0 flex-1">
            <RunningBody
              running={running}
              selectedId={pickedId}
              onSelect={(id) => (id === null ? setPicked(null) : select(id))}
              canvasRef={canvas}
            />
          </div>
        </div>
      )}
      {chat === null ? null : (
        <div className="relative flex-none max-[1040px]:h-[460px]!" style={{ height: size.height }}>
          {chat}
          <ActivitySide
            className="absolute inset-y-0 right-0 hidden w-[480px] @min-[1120px]/centre:flex"
            running={running}
            selected={starting ? null : selection}
            tree={entries ?? []}
            store={store}
            actions={actions}
            agentName={agentName}
            onSelect={jumpTo}
          />
        </div>
      )}
    </section>
  );
};
