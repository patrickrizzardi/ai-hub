import { useCallback, useDeferredValue, useMemo, useState } from 'react';

import type { Scene } from '@/components/canvas/routing';
import { useAgents, useProjects } from '@/features/library/api/queries';
import { useRunningWindow } from '@/features/sessions/api/boundedReads';
import { useSessionTrees } from '@/features/sessions/api/queries';
import type { FlowMessage, SessionTreeEntry, SessionView } from '@/features/sessions/api/types';
import { useSessionSocket } from '@/features/sessions/api/useSessionSocket';
import { createLiveStore } from '@/features/sessions/logic/liveStore';
import type { LiveStore } from '@/features/sessions/logic/liveStore';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';

import type { RunLayout } from './layout';
import { layoutTrees } from './layout';
import { routeRunning } from './routeRunning';
import type { Chief, Link, ProjectTree, RunState, Via } from './sessionTrees';
import { buildChiefs, buildLinks, buildTrees, dispatcherOf, runState } from './sessionTrees';

/** A tree stays up this long after its last session ran, so a finished run can be read before it leaves. */
const RECENT_MS = 30 * 60_000;
/** The most flow animations held at once, and how long one that never played is kept. */
const MAX_FLOWS = 40;
const FLOW_KEEP_MS = 10_000;

const noSessions: ReadonlyArray<string> = [];

export interface RunningSession {
  readonly id: string;
  /** The freshest row: the tree entry (which carries the cost) when loaded, else the list row. */
  readonly session: SessionView;
  readonly ownCostMicros: number | null;
  readonly agentName: string;
  readonly state: RunState;
  readonly dispatched: boolean;
  readonly lead: boolean;
  /** A session with no project drawn above the trees it started. */
  readonly chief: boolean;
  /** Null for a session with no project: a chief, a chief's kid, or a node in a project's tree. */
  readonly projectId: number | null;
  /**
   * The session this one hangs off: its dispatcher, whether in its own tree, in another project's
   * tree (a lead), or the chief above a lead.
   */
  readonly parentId: string | null;
  readonly via: Via | null;
}

/** One hub message to animate on the line between a session and the one that dispatched it. */
export interface FlowItem {
  readonly key: number;
  readonly at: number;
  readonly from: string;
  readonly to: string;
  readonly line: FlowMessage['line'];
  readonly what: FlowMessage['what'];
}

export interface Running {
  readonly status: 'pending' | 'error' | 'ready';
  readonly failure: string | null;
  readonly retry: () => void;
  readonly truncated: boolean;
  readonly trees: ReadonlyArray<ProjectTree>;
  readonly chiefs: ReadonlyArray<Chief>;
  readonly links: ReadonlyArray<Link>;
  readonly sessions: ReadonlyMap<string, RunningSession>;
  readonly projectName: (projectId: number | null) => string;
  readonly flows: ReadonlyArray<FlowItem>;
  readonly endFlow: (key: number) => void;
  /**
   * What the sessions followed through `followProject` have streamed since this page subscribed;
   * empty for a view that follows none.
   */
  readonly live: LiveStore;
}

export interface RunningOptions {
  /**
   * Follows the live events of this project's working sessions (a run or a wait) over the same
   * socket, so a tile can say what the agent is doing now. Left out or null, no session is followed
   * and only pushed rows arrive, which is all the Running view and the rail read.
   */
  readonly followProject?: number | null;
}

/** Where the Running canvas draws each session, and its lines routed round them. */
export interface RunningChart {
  readonly layout: RunLayout;
  readonly scene: Scene;
  /** The sessions are loaded and their first chart is still being drawn. */
  readonly drawing: boolean;
}

const noLayout: RunLayout = {
  boxes: {},
  labels: [],
  delegates: [],
  consults: [],
  across: [],
  routed: [],
};

/**
 * The Running canvas's boxes and lines, for the view that draws them; the Projects page reads the
 * same sessions and draws none, so it never pays for the routing. The chart is drawn in a deferred
 * render, so the page paints before a large chart's routing and nodes are done, and an update keeps
 * the last chart on screen until the next one is ready. The scene is routed again only when the
 * layout moves. The canvas reads no line's error words (every line is drawn, a fallback route
 * included), so they name no agent and a newly loaded agent name routes nothing again.
 */
export const useRunningChart = ({ trees, chiefs, links }: Running): RunningChart => {
  const latest = useMemo(() => layoutTrees(trees, chiefs, links), [trees, chiefs, links]);
  const layout = useDeferredValue(latest, noLayout);
  const scene = useMemo(() => routeRunning(layout, () => 'a session'), [layout]);
  const drawing = layout === noLayout && Object.keys(latest.boxes).length > 0;
  return { layout, scene, drawing };
};

/** The sessions on the path from `id` back to the top of what it hangs off, itself included. */
export const pathTo = (
  id: string | null,
  sessions: ReadonlyMap<string, RunningSession>,
): ReadonlySet<string> => {
  const path = new Set<string>();
  let current = id === null ? undefined : sessions.get(id);
  while (current !== undefined && !path.has(current.id)) {
    path.add(current.id);
    current = current.parentId === null ? undefined : sessions.get(current.parentId);
  }
  return path;
};

const isActive = (session: SessionView, cutoff: number): boolean =>
  session.active ||
  session.asking ||
  (session.lastRunAt !== null && Date.parse(session.lastRunAt) >= cutoff);

/** The session at the top of `id`'s dispatch chain, among the loaded ones. */
const topOf = (id: string, byId: ReadonlyMap<string, SessionView>): string => {
  let current = id;
  for (let steps = 0; steps < byId.size; steps += 1) {
    const parent = byId.get(current)?.parentSessionId;
    if (parent === null || parent === undefined || !byId.has(parent)) {
      break;
    }
    current = parent;
  }
  return current;
};

const reducedMotion = (): boolean =>
  typeof globalThis.matchMedia === 'function' &&
  globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The Running view's data: the running window over GET, kept live by the socket's pushed rows (one
 * cache, shared with the Sessions page) and its `flow` messages, grouped into one tree per project
 * lead and laid out. A tree is shown while any of its sessions is working or ran in the last half
 * hour, and a session with no project above it is shown while any tree under it is, with the
 * sessions with no project it started that ran in that half hour. A session with no project that
 * started only sessions with no project is shown the same way, while it or one of those is. A
 * session with no project that a tree's session started is a node of that tree.
 */
export const useRunning = ({ followProject = null }: RunningOptions = {}): Running => {
  const all = useRunningWindow();
  const agents = useAgents();
  const projects = useProjects();
  const now = useNow();
  const minute = Math.floor(now / 60_000);
  const [flows, setFlows] = useState<ReadonlyArray<FlowItem>>([]);

  const addFlow = useCallback((message: FlowMessage): void => {
    if (reducedMotion()) {
      return;
    }
    const at = Date.now();
    setFlows((held) => [
      ...held.filter((flow) => at - flow.at < FLOW_KEEP_MS).slice(1 - MAX_FLOWS),
      {
        key: (held.at(-1)?.key ?? 0) + 1,
        at,
        from: message.fromSessionId,
        to: message.toSessionId,
        line: message.line,
        what: message.what,
      },
    ]);
  }, []);
  const endFlow = useCallback((key: number): void => {
    setFlows((held) => held.filter((flow) => flow.key !== key));
  }, []);
  const [live] = useState(createLiveStore);

  const rows = all.data?.rows;
  const byId = useMemo(
    () => new Map<string, SessionView>((rows ?? []).map((row) => [row.id, row])),
    [rows],
  );
  const cutoff = minute * 60_000 - RECENT_MS;
  const trees = useMemo(
    () =>
      buildTrees(rows ?? []).filter((tree) =>
        tree.nodes.some((node) => isActive(node.session, cutoff)),
      ),
    [rows, cutoff],
  );
  const chiefs = useMemo(
    () =>
      buildChiefs(rows ?? [], trees, (session) => isActive(session, cutoff), {
        treeless: true,
      }),
    [rows, trees, cutoff],
  );
  const links = useMemo(() => buildLinks(rows ?? [], trees), [rows, trees]);
  // a chief with no tree under it is the top of its own run
  const roots = useMemo(
    () => [
      ...new Set([
        ...trees.map((tree) => topOf(tree.leadId, byId)),
        ...chiefs.filter((chief) => chief.parentId === null).map((chief) => chief.session.id),
      ]),
    ],
    [trees, chiefs, byId],
  );
  const costed = useSessionTrees(roots);

  const agentNames = useMemo(
    () => new Map((agents.data ?? []).map((agent) => [agent.id, agent.name])),
    [agents.data],
  );
  const sessions = useMemo(() => {
    const entries = new Map<string, SessionTreeEntry>(costed.map((entry) => [entry.id, entry]));
    const out = new Map<string, RunningSession>();
    const add = (
      source: SessionView,
      place: Pick<RunningSession, 'lead' | 'chief' | 'projectId' | 'parentId' | 'via'>,
    ): void => {
      const entry = entries.get(source.id);
      const session = entry ?? source;
      const dispatched = dispatcherOf(session, byId) !== undefined;
      out.set(session.id, {
        id: session.id,
        session,
        ownCostMicros: entry?.ownCostMicros ?? null,
        agentName:
          session.agentId === null ? 'deleted agent' : (agentNames.get(session.agentId) ?? 'agent'),
        state: runState(session, dispatched),
        dispatched,
        ...place,
      });
    };
    // a lead hangs off the chief that dispatched it, by a delegate line, or off a dispatcher in
    // another tree, by that session's own line
    const chiefOfLead = new Map(
      chiefs.flatMap((chief) => chief.leadIds.map((id) => [id, chief.session.id] as const)),
    );
    const linkTo = new Map(links.map((link) => [link.to, link] as const));
    for (const chief of chiefs) {
      add(chief.session, {
        lead: false,
        chief: true,
        projectId: null,
        parentId: chief.parentId,
        via: chief.parentId === null ? null : 'delegate',
      });
      for (const kid of chief.kids) {
        add(kid.session, {
          lead: false,
          chief: false,
          projectId: null,
          parentId: kid.parentId,
          via: kid.via,
        });
      }
    }
    for (const tree of trees) {
      for (const node of tree.nodes) {
        const chiefId = chiefOfLead.get(node.session.id);
        const link = linkTo.get(node.session.id);
        const above =
          chiefId === undefined ? undefined : { parentId: chiefId, via: 'delegate' as const };
        const { parentId, via } =
          above ?? (link === undefined ? node : { parentId: link.from, via: link.via });
        add(node.session, {
          lead: node.parentId === null,
          chief: false,
          projectId: node.session.noProject ? null : tree.projectId,
          parentId,
          via,
        });
      }
    }
    return out;
  }, [trees, chiefs, links, costed, byId, agentNames]);

  // keyed by the ids themselves: a row update that changes nothing here must not resubscribe
  const followKey =
    followProject === null
      ? ''
      : [...sessions.values()]
          .filter(
            (node) =>
              node.projectId === followProject && (node.state === 'run' || node.state === 'wait'),
          )
          .map((node) => node.id)
          .sort()
          .join(',');
  const follow = useMemo(() => (followKey === '' ? noSessions : followKey.split(',')), [followKey]);
  useSessionSocket({ store: live, follow, onFlow: addFlow });

  const projectNames = useMemo(
    () => new Map((projects.data ?? []).map((project) => [project.id, project.name])),
    [projects.data],
  );
  const projectName = useCallback(
    (id: number | null): string =>
      id === null ? 'no project' : (projectNames.get(id) ?? 'project'),
    [projectNames],
  );

  let status: Running['status'] = 'ready';
  if (all.isPending) {
    status = 'pending';
  } else if (all.isError && rows === undefined) {
    // a failed refetch keeps the trees it already had; only a first load that failed is an error
    status = 'error';
  }
  return {
    status,
    failure: all.error?.message ?? null,
    retry: () => inBackground(all.refetch()),
    truncated: all.data?.truncated ?? false,
    trees,
    chiefs,
    links,
    sessions,
    projectName,
    // a flow whose line was never drawn has no animation to end it: drop it by age instead, so it
    // never plays late when its line appears
    flows: flows.filter((flow) => now - flow.at < FLOW_KEEP_MS),
    endFlow,
    live,
  };
};
