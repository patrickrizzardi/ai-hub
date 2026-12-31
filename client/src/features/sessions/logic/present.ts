import { plural } from '@/lib/words';
import type { AgentNode } from '@/components/ui/AgentTree';
import type { AgentStatus } from '@/components/ui/AgentStatus';
import { formatAgo, formatElapsed } from '@/lib/duration';
import { formatTokens } from '@/lib/tokens';

import type { SessionTreeEntry, SessionView } from '../api/types';
import type { AgentLabel } from '../../agentControls/logic/holds';
import { holdRowLine } from '../../agentControls/logic/holds';
import type { RowPause } from '../../pauseAll/logic/pauseView';
import { timeOfDay } from '../../pauseAll/logic/pauseView';
import type { LiveSession } from './live';
import { openTool, toolCalls, toolWords } from './tools';

/*
 * How a session row reads on screen: its status, its current-step line and its clock. All of it
 * comes from the session's view (shared/validation/Session.ts) and, for a session the socket
 * follows, what it last streamed. A step line names the tool call in progress when a live one is
 * open, else says what the agent is doing in general ("Thinking", "Writing its answer").
 */

/** Waiting for an answer takes the amber mark; running, and waiting on dispatched agents, the spinner. */
export const agentStatus = (session: SessionView): AgentStatus => {
  if (session.asking || session.askingOwner) {
    return 'waiting';
  }
  if (session.mode === 'brief' && session.state === 'idle' && session.lastOutcome === 'finished') {
    return 'waiting';
  }
  if (session.state !== 'idle') {
    return 'running';
  }
  return session.lastOutcome === 'failed' || session.lastOutcome === 'stalled' ? 'failed' : 'done';
};

const outcomeWords = {
  finished: 'Done',
  failed: 'Failed',
  stalled: 'Stalled: the hub stopped it',
  stopped: 'Stopped',
  interrupted: 'Interrupted',
} as const;

const since = (session: SessionView, now: number): number =>
  session.lastRunAt === null ? 0 : now - Date.parse(session.lastRunAt);

/** " · 4m ago" for a session that has run, else nothing. */
const agoSuffix = (session: SessionView, now: number): string =>
  session.lastRunAt === null ? '' : ` · ${formatAgo(since(session, now))}`;

/** The agent's current step, in the dispatch tree's words: "▸ Thinking", "Done · 4m ago". */
export const stepLine = (
  session: SessionView,
  now: number,
  live: LiveSession | undefined,
  runningChildren: number,
): string => {
  // a hand-off ends the old run with a cancel, which its row records as `stopped`; it is not a Stop
  if (session.replacedBySessionId !== null) {
    return `Handed off${agoSuffix(session, now)}`;
  }
  if (session.asking) {
    return '? Asked a question, waiting for an answer';
  }
  if (session.askingOwner) {
    return '? Asked you a question, waiting for your answer';
  }
  if (session.mode === 'brief' && session.state === 'idle' && session.lastOutcome === 'finished') {
    return '⏸ Back brief ready, waiting for approval';
  }
  // a paused session is idle with an outcome, which would read "Done · 6m ago"
  if (session.pause === 'paused') {
    return '⏸ Paused';
  }
  if (session.state === 'waiting') {
    return runningChildren > 0
      ? `▸ Waiting on ${plural(runningChildren, 'agent')}`
      : '▸ Waiting on its agents';
  }
  if (session.state === 'running') {
    const tool = live === undefined ? null : openTool(toolCalls([], live), true);
    if (tool !== null) {
      return `▸ ${tool.label}`;
    }
    if (live?.activity === 'thinking') {
      return '▸ Thinking';
    }
    return live?.activity === 'writing' ? '▸ Writing its answer' : '▸ Working';
  }
  if (session.lastOutcome === null) {
    return 'Not run yet';
  }
  return `${outcomeWords[session.lastOutcome]}${agoSuffix(session, now)}`;
};

/** A running session's clock ("3:41") or, once idle, how long ago it last ran. */
export const clockOf = (session: SessionView, now: number): string => {
  if (session.lastRunAt === null) {
    return '';
  }
  return session.state === 'idle'
    ? formatAgo(since(session, now))
    : formatElapsed(since(session, now));
};

export interface ContextFill {
  readonly percent: number;
  readonly used: number;
  readonly max: number;
}

/** The session's context fill, from the live stream when it has one newer than the row. */
export const contextOf = (session: SessionView, live?: LiveSession): ContextFill | null => {
  if (live?.context !== null && live?.context !== undefined) {
    return live.context;
  }
  const { contextTokens, contextWindow } = session;
  return contextTokens === null || contextWindow === null || contextWindow === 0
    ? null
    : { percent: (contextTokens / contextWindow) * 100, used: contextTokens, max: contextWindow };
};

/** A context fill as the pane and the cards show it: "62% · 124k / 200k". */
export const contextLabel = (fill: ContextFill): string =>
  `${Math.round(fill.percent)}% · ${formatTokens(fill.used)} / ${formatTokens(fill.max)}`;

/**
 * The first line of a message or an answer, as a folded row's preview: blank lines and markdown's
 * leading marks (headings, bullets, quotes, emphasis) dropped, so "## Plan" reads "Plan".
 */
export const previewOf = (text: string): string => {
  const line = text.split('\n').find((candidate) => candidate.trim() !== '') ?? '';
  return line
    .replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+\.\s+)/, '')
    .replace(/[*_`]/g, '')
    .trim();
};

/**
 * The tree's rows in the order they are drawn: each session directly under its parent, a parent's
 * children in the order `tree` lists them. `tree` itself is in creation order (the server's order,
 * and the order a live dispatch is appended in), which puts a later dispatch of an earlier agent
 * below the sessions another agent started in between. A session whose parent is not in `tree`
 * is drawn as a child of the first row.
 */
const drawOrder = (
  tree: ReadonlyArray<SessionView>,
): Array<{ readonly entry: SessionView; readonly depth: number }> => {
  const [root] = tree;
  if (root === undefined) {
    return [];
  }
  const ids = new Set(tree.map((entry) => entry.id));
  const childrenOf = new Map<string, Array<SessionView>>();
  for (const entry of tree.slice(1)) {
    const parent =
      entry.parentSessionId !== null && ids.has(entry.parentSessionId)
        ? entry.parentSessionId
        : root.id;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), entry]);
  }
  const drawn: Array<{ readonly entry: SessionView; readonly depth: number }> = [];
  const place = (entry: SessionView, depth: number): void => {
    drawn.push({ entry, depth });
    const children = childrenOf.get(entry.id) ?? [];
    // a handed-off child is followed at once by its successor, not by the siblings that came between
    const placeWithSuccessors = (child: SessionView): void => {
      place(child, depth + 1);
      const successor = children.find((other) => other.id === child.replacedBySessionId);
      if (successor !== undefined) {
        placeWithSuccessors(successor);
      }
    };
    for (const child of children) {
      if (!children.some((other) => other.replacedBySessionId === child.id)) {
        placeWithSuccessors(child);
      }
    }
  };
  place(root, 0);
  return drawn;
};

/** What a tree row looks up about a session beyond its view. */
export interface TreeLookups {
  readonly liveOf: (id: string) => LiveSession | undefined;
  /** When the hub accepted this session's hand-off while it is still on its way; else null. */
  readonly handingOffSince?: (session: SessionView) => number | null;
  /** What Pause all makes of this session's row while it stands; null for a session it leaves be. */
  readonly pauseOf?: (id: string) => RowPause | null;
  /** "Planner #31", for a hold an agent set. */
  readonly agentLabel?: AgentLabel;
}

/** A row Pause all stops or holds, or the owner paused: its status and step line, which take over from the run's. */
const pauseStatusAndStep = (
  paused: RowPause,
): { readonly status: AgentStatus; readonly step: string; readonly stepDetail?: string } => {
  if (paused.own) {
    // a hold from before the hub recorded who set it
    return { status: 'paused', step: '‖ Paused', stepDetail: ' · Resume all releases it' };
  }
  if (paused.stopping) {
    return { status: 'stopping', step: '◌ Stopping · ending its current step' };
  }
  return {
    status: 'held',
    step: '‖ Held by Pause all',
    ...(paused.stoppedAt === null
      ? {}
      : { stepDetail: ` · step stopped at ${timeOfDay(paused.stoppedAt)}` }),
  };
};

/**
 * A row held by a per-agent Pause or Stop, from the session's own hold (SessionView.hold): who set it
 * and who can release it. Yours reads amber, with its glyph (‖ paused, ■ stopped); an agent's reads dim.
 */
const holdStatusAndStep = (
  hold: NonNullable<SessionView['hold']>,
  agentLabel: AgentLabel,
): { readonly status: AgentStatus; readonly step: string } => {
  const yoursStatus = hold.stopped ? 'stopped' : 'held';
  return {
    status: hold.owner ? yoursStatus : 'paused',
    step: `${hold.stopped ? '■' : '‖'} ${holdRowLine(hold, agentLabel)}`,
  };
};

/** What a pausing session is waiting for: its open tool call's name, else "its tool call". */
const pausingFor = (live: LiveSession | undefined): string => {
  const call = live === undefined ? null : openTool(toolCalls([], live), true);
  return call === null ? 'its tool call' : toolWords(call).name;
};

/**
 * The row of a session held or being held by its own per-agent Pause or Stop: a hold shows who set
 * it, a Pause still waiting on its tool call shows what it waits for. A replaced session has neither.
 */
const ownHoldStatusAndStep = (
  entry: SessionView,
  agentLabel: AgentLabel,
  live: LiveSession | undefined,
): { readonly status: AgentStatus; readonly step: string } | null => {
  if (entry.replacedBySessionId !== null) return null;
  if (entry.pause === 'paused' && entry.hold !== null) {
    return holdStatusAndStep(entry.hold, agentLabel);
  }
  if (entry.pause === 'pausing') {
    return {
      status: 'stopping',
      step: `◌ Pausing · waiting for ${pausingFor(live)}`,
    };
  }
  return null;
};

/** A row's status and step line: a hand-off in progress, or finished, takes over from the run's. */
const statusAndStep = (
  entry: SessionView,
  now: number,
  {
    live,
    runningChildren,
    handOffStart,
  }: {
    readonly live: LiveSession | undefined;
    readonly runningChildren: number;
    readonly handOffStart: number | null;
  },
): { readonly status: AgentStatus; readonly step: string } => {
  if (entry.replacedBySessionId !== null) {
    return { status: 'done', step: 'Handed off · continued below' };
  }
  if (handOffStart !== null) {
    return {
      status: 'running',
      step: `⇢ Handing off · writing its note · ${formatElapsed(now - handOffStart)}`,
    };
  }
  return { status: agentStatus(entry), step: stepLine(entry, now, live, runningChildren) };
};

/** The tree's rows, each under its parent, with each one's depth below the session the pane is rooted at. */
export const treeNodes = (
  tree: ReadonlyArray<SessionView>,
  now: number,
  nameOf: (session: SessionView) => string,
  {
    liveOf,
    handingOffSince = () => null,
    pauseOf = () => null,
    agentLabel = (agentId) => `agent #${agentId}`,
  }: TreeLookups,
): Array<AgentNode> =>
  drawOrder(tree).map(({ entry, depth }) => {
    const runningChildren = tree.filter(
      (other) => other.parentSessionId === entry.id && other.state !== 'idle',
    ).length;
    const pauseRow = entry.replacedBySessionId === null ? pauseOf(entry.id) : null;
    // a session paused on its own whose run is still closing is still working: its row says so
    const paused = pauseRow?.own === true && entry.pause !== 'paused' ? null : pauseRow;
    // a per-agent Pause or Stop, from the session's own row: who set it and who can release it
    const ownHoldRow = ownHoldStatusAndStep(entry, agentLabel, liveOf(entry.id));
    return {
      id: entry.id,
      depth: Math.min(depth, 2) as 0 | 1 | 2,
      name:
        entry.hubVerifier === null
          ? nameOf(entry)
          : `${nameOf(entry)} (hub verifier · ${entry.hubVerifier.lens})`,
      task: entry.title ?? 'Untitled session',
      ...(ownHoldRow ??
        (paused === null
          ? statusAndStep(entry, now, {
              live: liveOf(entry.id),
              runningChildren,
              handOffStart: handingOffSince(entry),
            })
          : pauseStatusAndStep(paused))),
      elapsed: clockOf(entry, now),
      ...(paused === null || paused.stopping
        ? {}
        : {
            waiting: paused.waiting,
            ...(paused.own && entry.hold !== null && !entry.hold.owner ? { agentHold: true } : {}),
          }),
    };
  });

/** How many sessions sit below `id`, at any depth. */
export const descendants = (tree: ReadonlyArray<SessionTreeEntry>, id: string): number => {
  const direct = tree.filter((entry) => entry.parentSessionId === id);
  return direct.reduce((total, entry) => total + descendants(tree, entry.id), direct.length);
};
