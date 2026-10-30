import type { SessionView } from '@/features/sessions/api/types';

/*
 * The Running view's model: the user's sessions as one tree per project lead. Pure: session rows
 * in, trees out, so the lead rule is tested without a screen (ui-standards, "Org chart").
 */

/** How a session hangs off the one that dispatched it: a delegate line, or a consult line. */
export type Via = 'delegate' | 'consult';

export interface TreeNode {
  readonly session: SessionView;
  /** The session that dispatched it, inside this tree; null for the lead. */
  readonly parentId: string | null;
  /** The line it hangs off; null for the lead. */
  readonly via: Via | null;
}

export interface ProjectTree {
  readonly projectId: number;
  readonly leadId: string;
  /** The lead first, then every session below it in the same project, each after its parent. */
  readonly nodes: ReadonlyArray<TreeNode>;
}

const byCreation = (a: SessionView, b: SessionView): number =>
  a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt);

/**
 * A session's dispatcher, when that session is among `all`. A session whose dispatcher is not in
 * the list (deleted, or not loaded) reads as one nobody dispatched.
 */
export const dispatcherOf = (
  session: SessionView,
  all: ReadonlyMap<string, SessionView>,
): SessionView | undefined =>
  session.parentSessionId === null ? undefined : all.get(session.parentSessionId);

/**
 * A project lead is a position, not an agent: the session that crossed into its project. Its own
 * project is set, and its dispatcher's is empty or different, or it has no dispatcher. A session
 * with no project (the user's top-level agent) is never a lead.
 */
export const isLead = (session: SessionView, dispatcher: SessionView | undefined): boolean =>
  session.projectId !== null &&
  (dispatcher === undefined || dispatcher.projectId !== session.projectId);

/**
 * One tree per lead, grouped by project and oldest lead first within one. A tree holds the lead and every session below it that
 * runs in the same project; a session that crosses into another project (or out of any) heads
 * a tree of its own, so two dispatches entering one project make two trees. A consult session
 * hangs off its asker by a consult line, every other one by a delegate line.
 */
export const buildTrees = (sessions: ReadonlyArray<SessionView>): Array<ProjectTree> => {
  const all = new Map(sessions.map((session) => [session.id, session]));
  const children = new Map<string, Array<SessionView>>();
  for (const session of [...sessions].sort(byCreation)) {
    if (session.parentSessionId !== null) {
      children.set(session.parentSessionId, [
        ...(children.get(session.parentSessionId) ?? []),
        session,
      ]);
    }
  }
  const trees: Array<ProjectTree> = [];
  for (const lead of [...sessions].sort(byCreation)) {
    const { projectId } = lead;
    if (projectId === null || !isLead(lead, dispatcherOf(lead, all))) {
      continue;
    }
    const nodes: Array<TreeNode> = [{ session: lead, parentId: null, via: null }];
    // parents are pushed before their children, so the list reads parent first as it grows
    for (const { session: parent } of nodes) {
      for (const child of children.get(parent.id) ?? []) {
        if (child.projectId === projectId) {
          nodes.push({
            session: child,
            parentId: parent.id,
            via: child.mode === 'consult' ? 'consult' : 'delegate',
          });
        }
      }
    }
    trees.push({ projectId, leadId: lead.id, nodes });
  }
  // grouped by project; the sort is stable, so a project's concurrent leads stay oldest first
  return trees.sort((a, b) => a.projectId - b.projectId);
};

/** Every state a node can show: the mockup's eight (docs/mockups/org-chart.html, States). */
export type RunState = 'run' | 'need' | 'wait' | 'idle' | 'done' | 'fail' | 'stall' | 'stop';

/** How a run that did not finish reads. */
const endedStates = {
  failed: 'fail',
  stalled: 'stall',
  stopped: 'stop',
  interrupted: 'stop',
} as const satisfies Record<Exclude<NonNullable<SessionView['lastOutcome']>, 'finished'>, RunState>;

/** A back brief written and waiting for its dispatcher to approve it. */
const briefReady = (session: SessionView): boolean =>
  session.mode === 'brief' && session.state === 'idle' && session.lastOutcome === 'finished';

/** The label a session's line carries while it asks, waits on a back brief approval, or has failed. */
export const lineLabel = (session: SessionView): 'question' | 'backBrief' | 'failed' | null => {
  if (session.asking) {
    return 'question';
  }
  if (briefReady(session)) {
    return 'backBrief';
  }
  return session.state === 'idle' && session.lastOutcome === 'failed' ? 'failed' : null;
};

/**
 * What a session is doing, as the chart names it. A question to its dispatcher, or a back brief
 * waiting for approval, needs you only when nobody but you dispatched it; with an agent above, it
 * reads "waiting on agent". A finished run is "done" for a dispatched session (its debrief went
 * up) and just "idle" for one you started.
 */
export const runState = (session: SessionView, dispatched: boolean): RunState => {
  if (session.asking || briefReady(session)) {
    return dispatched ? 'wait' : 'need';
  }
  if (session.state === 'running') {
    return 'run';
  }
  if (session.state === 'waiting') {
    return 'wait';
  }
  const { lastOutcome } = session;
  if (lastOutcome === null) {
    return 'idle';
  }
  if (lastOutcome === 'finished') {
    return dispatched ? 'done' : 'idle';
  }
  return endedStates[lastOutcome];
};

/** A node at rest, drawn dimmed: its session finished and reported, or was stopped. A failure stays loud. */
export const isFinished = (state: RunState): boolean => state === 'done' || state === 'stop';
