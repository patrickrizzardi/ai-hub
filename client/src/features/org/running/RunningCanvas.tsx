import type { ReactElement, Ref } from 'react';
import { useEffect, useMemo, useState } from 'react';

import type { CanvasApi, CanvasItem, ShortcutGroup, View } from '@/components/canvas/Canvas';
import type { MapTone } from '@/components/canvas/Minimap';
import { Canvas } from '@/components/canvas/Canvas';
import type { DrawnPath } from '@/components/canvas/LineLayer';
import { LineLayer } from '@/components/canvas/LineLayer';
import type { Scene } from '@/components/canvas/routing';
import { chipPoint, pathData } from '@/components/canvas/paths';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { Kbd } from '@/components/ui/Kbd';
import { cx } from '@/lib/cx';
import { formatUsdMicros } from '@/lib/duration';

import { LineChip } from './LineChip';
import { NODE_H, NODE_W } from './layout';
import { ATTENTION } from './runStates';
import { Age, SessionNode } from './SessionNode';
import type { FlowItem, Running, RunningChart, RunningSession } from './useRunning';
import { pathTo } from './useRunning';
import type { RunState } from './sessionTrees';
import { isFinished, lineLabel } from './sessionTrees';

const shortcuts: ReadonlyArray<ShortcutGroup> = [
  {
    title: 'Read the graph',
    rows: [
      { label: 'Trace a session to the start', keys: 'Click it' },
      { label: 'Jump to a session', keys: 'Click a row in Running now' },
      {
        label: 'Clear the selection',
        keys: (
          <>
            <Kbd>Esc</Kbd> or click empty canvas
          </>
        ),
      },
    ],
  },
];

const outcomeColours = { failure: 'bg-crit', backBrief: 'bg-warn', debrief: 'bg-ok' } as const;

/** What a message in flight is coloured by: its line while it is ordinary talk, its state when it is an outcome. */
const flowColour = (flow: FlowItem): string => {
  if (flow.what === 'message') {
    return flow.line === 'consult' ? 'bg-line-consult' : 'bg-line-delegate';
  }
  return outcomeColours[flow.what];
};

/**
 * The session a flow's line belongs to (lines are named after the session they lead to), and
 * whether the message runs against the line's own direction, up to the one that dispatched.
 */
const lineOf = (
  flow: FlowItem,
  sessions: ReadonlyMap<string, RunningSession>,
): { readonly sessionId: string; readonly up: boolean } | null => {
  if (sessions.get(flow.to)?.parentId === flow.from) {
    return { sessionId: flow.to, up: false };
  }
  if (sessions.get(flow.from)?.parentId === flow.to) {
    return { sessionId: flow.from, up: true };
  }
  return null;
};

const nameOf = (sessions: ReadonlyMap<string, RunningSession>, id: string): string =>
  sessions.get(id)?.agentName ?? 'unknown session';

/*
 * Each message in flight, a chevron that travels its line once from sender to receiver. It takes
 * its line's colour; a failure, a back brief and a debrief keep red, amber and green. It removes
 * itself when its animation ends.
 */
const Chevrons = ({
  flows,
  running,
  scene,
  onEnd,
}: {
  readonly flows: ReadonlyArray<FlowItem>;
  readonly running: Running;
  readonly scene: Scene;
  readonly onEnd: (key: number) => void;
}): ReactElement => (
  <>
    {flows.map((flow) => {
      const found = lineOf(flow, running.sessions);
      const routed =
        found === null ? undefined : scene.lines.find((line) => line.id === found.sessionId);
      if (found === null || routed === undefined) {
        return null;
      }
      const pts = found.up ? [...routed.pts].reverse() : routed.pts;
      return (
        <i
          key={flow.key}
          role="img"
          aria-label={`${flow.what}, ${nameOf(running.sessions, flow.from)} to ${nameOf(running.sessions, flow.to)}`}
          onAnimationEnd={() => onEnd(flow.key)}
          style={{ offsetPath: `path('${pathData(pts, 6)}')` }}
          className={cx(
            'pointer-events-none absolute top-0 left-0 z-[3] size-[11px] animate-travel [clip-path:polygon(0_0,100%_50%,0_100%)] [offset-anchor:50%_50%] [offset-rotate:auto]',
            flowColour(flow),
          )}
        />
      );
    })}
  </>
);

/** The sessions that appeared after the first load: their lines draw in and their nodes fade in. */
const useArrivals = (ids: ReadonlyArray<string>, ready: boolean): ReadonlySet<string> => {
  const [seen, setSeen] = useState<{
    readonly all: ReadonlySet<string>;
    readonly fresh: ReadonlySet<string>;
  } | null>(null);
  useEffect(() => {
    if (!ready) {
      return;
    }
    setSeen((held) => {
      if (held === null) {
        return { all: new Set(ids), fresh: new Set() };
      }
      const added = ids.filter((id) => !held.all.has(id));
      return added.length === 0
        ? held
        : { all: new Set([...held.all, ...added]), fresh: new Set([...held.fresh, ...added]) };
    });
  }, [ids, ready]);
  return seen?.fresh ?? new Set<string>();
};

const mapTones: Record<RunState, MapTone> = {
  run: 'run',
  wait: 'wait',
  need: 'warn',
  stall: 'warn',
  fail: 'crit',
  idle: 'faint',
  done: 'faint',
  stop: 'faint',
};

/*
 * A tree's label: the project, what its lead is doing, how long it has run, what it cost, how many
 * need a look. Opaque, so a chief's line down to the lead passes behind it.
 */
const TreeLabelView = ({
  running,
  leadId,
  x,
  y,
  w,
}: {
  readonly running: Running;
  readonly leadId: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
}): ReactElement | null => {
  const lead = running.sessions.get(leadId);
  const tree = running.trees.find((candidate) => candidate.leadId === leadId);
  if (lead === undefined || tree === undefined) {
    return null;
  }
  const members = tree.nodes.flatMap((node) => running.sessions.get(node.session.id) ?? []);
  const attention = members.filter((member) => ATTENTION.has(member.state));
  const failed = attention.some((member) => member.state === 'fail');
  const costs = members.flatMap((member) => member.ownCostMicros ?? []);
  return (
    <div
      data-tree={leadId}
      style={{ left: x, top: y, width: w }}
      className="absolute z-[1] flex items-baseline gap-2.5 border-b border-line-solid bg-region px-0.5 pb-[9px] whitespace-nowrap"
    >
      <b className="text-heading leading-[1.2] font-semibold tracking-[-0.01em]">
        {running.projectName(tree.projectId)}
      </b>
      <Badge mono className="max-w-[220px] flex-initial self-center truncate">
        {lead.session.title ?? 'Untitled session'}
      </Badge>
      <span
        className="font-mono text-small text-dim"
        title="How long the lead has been working in this project"
      >
        <Age since={lead.session.createdAt} />
      </span>
      {costs.length === 0 ? null : (
        <span
          className="font-mono text-small text-dim"
          title="Total cost of this project's sessions"
        >
          {formatUsdMicros(costs.reduce((sum, micros) => sum + micros, 0))}
        </span>
      )}
      {attention.length === 0 ? null : (
        <span className={cx('font-mono text-small', failed ? 'text-crit' : 'text-warn')}>
          {attention.length} need a look
        </span>
      )}
    </div>
  );
};

interface RunningCanvasProps {
  readonly running: Running;
  readonly chart: RunningChart;
  /** The session picked, whose path back to its lead is traced. */
  readonly selectedId: string | null;
  /** A node was clicked, or null for a click on empty canvas or Esc. */
  readonly onSelect: (id: string | null) => void;
  readonly canvasRef?: Ref<CanvasApi>;
  readonly savedView?: View | null;
  readonly onSaveView?: (view: View) => void;
}

/**
 * The live session trees on the shared canvas: one tree per project lead, the lines routed round
 * the nodes, a message chevron travelling each line as the hub sends one. A session that appears
 * after load draws its line in. Selecting a node traces its path back to its lead and dims the rest.
 */
export const RunningCanvas = ({
  running,
  chart: { layout, scene },
  selectedId,
  onSelect,
  canvasRef,
  savedView = null,
  onSaveView,
}: RunningCanvasProps): ReactElement => {
  const { sessions, flows, status } = running;
  const ids = useMemo(() => [...sessions.keys()], [sessions]);
  const fresh = useArrivals(ids, status === 'ready');
  const path = pathTo(selectedId, sessions);
  // the nodes, coloured by state on the minimap, and each tree's label, which Fit must frame too
  const items = useMemo<Array<CanvasItem>>(
    () => [
      ...Object.entries(layout.boxes).map(([id, box]) => ({
        ...box,
        tone: mapTones[sessions.get(id)?.state ?? 'idle'],
        ...(id === selectedId ? { picked: true } : {}),
      })),
      ...layout.labels.map((label) => ({
        x: label.x,
        y: label.y,
        w: label.w,
        h: 1,
        frameOnly: true,
      })),
    ],
    [layout, sessions, selectedId],
  );
  const paths: Array<DrawnPath> = scene.lines.map((line) => {
    const target = sessions.get(line.id);
    let tone: DrawnPath['tone'] = undefined;
    if (selectedId !== null) {
      tone = path.has(line.id) ? 'traced' : 'dimmed';
    } else if (target !== undefined && isFinished(target.state)) {
      tone = 'finished';
    }
    const dispatcherId = target?.parentId ?? null;
    const dispatcherName = dispatcherId === null ? undefined : nameOf(sessions, dispatcherId);
    return {
      id: line.id,
      kind: line.kind,
      ...(target === undefined || dispatcherName === undefined
        ? {}
        : { label: `${dispatcherName} to ${target.agentName}` }),
      pts: line.pts,
      inert: true,
      ...(tone === undefined ? {} : { tone }),
      ...(fresh.has(line.id) ? { drawIn: true } : {}),
    };
  });
  return (
    <Canvas
      {...(canvasRef === undefined ? {} : { ref: canvasRef })}
      label="Running sessions canvas. Drag empty space to pan, Control and scroll to zoom."
      items={items}
      shortcuts={shortcuts}
      initialView={savedView}
      {...(onSaveView === undefined ? {} : { onViewChange: onSaveView })}
      onBackgroundClick={() => onSelect(null)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          onSelect(null);
        }
      }}
      overlay={() =>
        // nothing drawn at all: a run with no project has boxes but no tree label
        status === 'ready' && Object.keys(layout.boxes).length === 0 ? (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <EmptyState
              title="Nothing is running"
              description="When a session starts work in a project or dispatches an agent, it appears here and its lines draw in as it dispatches."
            />
          </div>
        ) : null
      }
    >
      <LineLayer paths={paths} />
      {scene.lines.map((line) => {
        const node = sessions.get(line.id);
        const kind = node === undefined ? null : lineLabel(node.session);
        return kind === null ? null : (
          <LineChip key={line.id} kind={kind} at={chipPoint(line.pts, 0.7)} />
        );
      })}
      {layout.labels.map((label) => (
        <TreeLabelView key={label.leadId} running={running} {...label} />
      ))}
      {[...sessions.values()].map((node) => {
        const box = layout.boxes[node.id];
        return box === undefined ? null : (
          <SessionNode
            key={node.id}
            id={node.id}
            name={node.agentName}
            title={node.session.title ?? 'Untitled session'}
            state={node.state}
            startedAt={node.session.createdAt}
            cost={node.ownCostMicros === null ? null : formatUsdMicros(node.ownCostMicros)}
            lead={node.lead}
            noProject={node.projectId === null && !node.chief}
            selected={selectedId === node.id}
            at={{ x: box.x, y: box.y, w: NODE_W, h: NODE_H }}
            arrived={fresh.has(node.id)}
            onSelect={onSelect}
          />
        );
      })}
      <Chevrons flows={flows} running={running} scene={scene} onEnd={running.endFlow} />
    </Canvas>
  );
};
