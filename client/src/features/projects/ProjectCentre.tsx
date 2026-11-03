import type { CSSProperties, ReactElement, ReactNode, Ref } from 'react';
import { useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import type { CanvasApi } from '@/components/canvas/Canvas';
import { Button } from '@/components/ui/Button';
import { Splitter, useStoredSize } from '@/components/ui/Splitter';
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
import type { SplitLimits } from '@/lib/splitter';
import { clampSplit } from '@/lib/splitter';
import type { ElementSize } from '@/lib/useElementSize';
import { useElementSize } from '@/lib/useElementSize';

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
/**
 * The stream the chat opens with on top of its chrome: a dispatched session's whole card and the
 * line after it, as the mockup's chat shows, with the answer's foot and the stream's own padding.
 */
const readableStream = 170;
/** From this width of the centre column the Activity list sits beside the chat. */
const activityFrom = 1120;
/** Beside Activity the chat opens at least this tall, or this share of the column if less. */
const besideBase = 520;
const besideShare = 0.4;
/**
 * The chat's height beside Activity when the column has room for it, as Activity shares that
 * height: its search and chips (about 120 px), the agent list's floor (150), the stream's floor
 * under it (230), and about 120 px for the list's splitter to move in.
 */
const activityRoom = 620;
/** What the chat leaves the chart and its key when it opens taller for Activity's splitter. */
const chartRoom = 480;

/** The lead whose run is the freshest: the one the chat opens on while nothing is picked. */
const newestLead = (running: Running): RunningSession | undefined =>
  running.trees
    .flatMap((tree) => running.sessions.get(tree.leadId) ?? [])
    .sort((a, b) =>
      (b.session.lastRunAt ?? b.session.createdAt).localeCompare(
        a.session.lastRunAt ?? a.session.createdAt,
      ),
    )[0];

/**
 * What the centre shows where the chart would be while there is none (a clone under way or failed,
 * nothing running): a left-aligned block in the middle of the column, its title with an optional
 * mark beside it, a line or two, and the way forward.
 */
export const CentreNote = ({
  title,
  mark,
  description,
  action,
}: {
  readonly title: string;
  /** Beside the title, such as the clone's spinner. */
  readonly mark?: ReactNode;
  readonly description: string;
  readonly action?: ReactNode;
}): ReactElement => (
  <div className="grid min-h-60 flex-1 place-content-center justify-items-start gap-2.5 bg-region px-7 py-6">
    <h2 className="m-0 flex items-center gap-2 text-heading font-semibold tracking-[-0.01em] text-fg">
      {mark}
      {title}
    </h2>
    <p className="m-0 max-w-[52ch] text-row leading-[1.55] text-dim">{description}</p>
    {action === undefined ? null : (
      <div className="mt-1 flex flex-wrap items-center gap-2">{action}</div>
    )}
  </div>
);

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
    <CentreNote
      title={`Nothing is running in ${project.name}`}
      description={`${lastLine}${attachedLine} Message the project lead to start work, and its tree draws here as it dispatches.`}
      action={
        <>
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
        </>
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
 * The chat's height: dragged by its grip, and never so tall the chart above drops below its floor.
 * It starts at its own chrome (header, note and message box, measured by the chat) plus a readable
 * stream. Where Activity sits beside it, it opens at 40% of the column (at most 520 px), or, when
 * the column can spare it and still leave the chart 480 px, at 620 px, so Activity's list has room
 * to drag the bar under it. It keeps that height until it is dragged.
 */
const useChatHeight = (
  box: ElementSize,
): {
  readonly height: number;
  readonly maxHeight: number;
  readonly onResize: (h: number) => void;
  readonly onChrome: (h: number) => void;
} => {
  const [height, setHeight] = useState<number | null>(null);
  const [chrome, setChrome] = useState<number | null>(null);
  const maxHeight = box.height - chartFloor;
  if (height === null && chrome !== null && chrome > 0 && box.height > 0) {
    const beside =
      box.width >= activityFrom
        ? Math.max(
            Math.min(besideBase, box.height * besideShare),
            Math.min(activityRoom, box.height - chartRoom),
          )
        : 0;
    setHeight(Math.round(Math.min(Math.max(chrome + readableStream, beside), maxHeight)));
  }
  // a window made shorter since the chat was sized squeezes the chat, not the chart
  const bounded = Math.min(height ?? fallbackHeight, maxHeight > 0 ? maxHeight : Infinity);
  return { height: Math.max(200, bounded), maxHeight, onResize: setHeight, onChrome: setChrome };
};

/** The Activity list's width beside the chat until this viewer drags its edge. */
const activityDefault = 480;
/** The narrowest Activity list: its chips on one line and a readable stream. */
const activityMin = 320;
/** What the chat keeps beside a widened Activity list. */
const chatFloor = 560;
/** Where this viewer's Activity width is kept. */
const activityKey = 'hub.projects.activityWidth';

/**
 * The Activity list's width beside the chat: the default until this viewer drags its edge, then
 * the width they chose, held between its floor and what leaves the chat its own. A narrower window
 * re-clamps it; a double-click on the edge returns to the default.
 */
const useActivityWidth = (
  box: ElementSize,
): {
  readonly width: number;
  readonly limits: SplitLimits;
  readonly onWidth: (width: number | null) => void;
} => {
  const [stored, setStored] = useStoredSize(activityKey);
  const limits = { min: activityMin, max: box.width - chatFloor };
  return { width: clampSplit(stored ?? activityDefault, limits), limits, onWidth: setStored };
};

/** The width as the CSS variable the chat's margin, the list and its edge all read. */
const activityWidthVar = (width: number): CSSProperties =>
  ({ '--activity-width': `${width}px` }) as CSSProperties;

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
  const columnSize = useElementSize(column);
  const size = useChatHeight(columnSize);
  const activity = useActivityWidth(columnSize);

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
  const frame = {
    ...size,
    focusCall,
    className: 'h-full @min-[1120px]/centre:mr-(--activity-width)',
  };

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
        <div
          className="relative flex-none max-[1040px]:h-[460px]!"
          style={{ height: size.height, ...activityWidthVar(activity.width) }}
        >
          {chat}
          <Splitter
            aria-label="Resize the Activity list"
            orientation="vertical"
            grows="backward"
            size={activity.width}
            limits={activity.limits}
            onSizeChange={activity.onWidth}
            onReset={() => activity.onWidth(null)}
            className="absolute inset-y-0 right-(--activity-width) z-[4] -mr-[5px] hidden @min-[1120px]/centre:grid"
          />
          <ActivitySide
            className="absolute inset-y-0 right-0 hidden w-(--activity-width) @min-[1120px]/centre:flex"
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
