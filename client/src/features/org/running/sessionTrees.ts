import type { SessionView } from '@/features/sessions/api/types';

/*
 * The Running view's model: the user's sessions as one tree per project lead, the sessions with no
 * project that started none of their own drawn inside the tree of whoever started them, the ones
 * above the leads they started drawn as chiefs, and a link from a dispatcher to a lead in another
 * tree. Every dispatch and consult has a line. Pure: session rows in, trees, chiefs and links out,
 * so the lead rule is tested without a screen (ui-standards, "Org chart").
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

const viaOf = (session: SessionView): Via => (session.mode === 'consult' ? 'consult' : 'delegate');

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
 * with no project is never a lead: it sits above the leads it started, as a `Chief`.
 */
export const isLead = (session: SessionView, dispatcher: SessionView | undefined): boolean =>
  session.projectId !== null &&
  (dispatcher === undefined || dispatcher.projectId !== session.projectId);

/**
 * Every lead among `sessions`, oldest first, whatever its project: the one place the lead rule is
 * applied. O(n log n) time, O(n) memory: indexes the sessions and sorts a copy.
 */
const leadsOf = (sessions: ReadonlyArray<SessionView>): Array<SessionView> => {
  const all = new Map(sessions.map((session) => [session.id, session]));
  return [...sessions]
    .sort(byCreation)
    .filter((session) => isLead(session, dispatcherOf(session, all)));
};

/**
 * Whether any dispatcher above `session`, as far up as the rows go, runs in `projectId`. A dispatcher
 * that is not among `all` ends the walk, and a visited set ends it on a dispatch loop in the rows.
 * O(depth) time, O(depth) memory.
 */
const hasAncestorIn = (
  session: SessionView,
  projectId: number,
  all: ReadonlyMap<string, SessionView>,
): boolean => {
  const seen = new Set<string>([session.id]);
  let above = dispatcherOf(session, all);
  while (above !== undefined && !seen.has(above.id)) {
    if (above.projectId === projectId) {
      return true;
    }
    seen.add(above.id);
    above = dispatcherOf(above, all);
  }
  return false;
};

/**
 * What the project's Sessions tab lists and Talk to lead picks from, oldest first: the sessions in
 * the project with no session of the project anywhere above them, retired ones included. So the
 * highest session in the project shows whatever sits above it in another project or in none, and
 * nothing below it shows, even a later session of the chain that comes back into the project. This
 * is Chief's rule for the tab, not the Running view's `isLead`, which also makes a session that
 * re-enters the project a lead. A verifier session is left out: the hub started it for a card, so
 * nobody talks to it as a lead. O(n * depth + n log n) time, O(n) memory: indexes the rows, walks
 * each candidate's dispatchers, sorts a copy.
 */
export const projectLeads = (
  sessions: ReadonlyArray<SessionView>,
  projectId: number,
): Array<SessionView> => {
  const all = new Map(sessions.map((session) => [session.id, session]));
  return [...sessions]
    .sort(byCreation)
    .filter(
      (session) =>
        session.projectId === projectId &&
        session.verifiesTaskId === null &&
        !hasAncestorIn(session, projectId, all),
    );
};

/**
 * One tree per lead, grouped by project and oldest lead first within one. A tree holds the lead and
 * every session below it that runs in the same project, plus every session with no project below
 * it (a specialist the lead called in, and what that one started that is not a lead). A session
 * that crosses into a project different from its dispatcher's heads a tree of its own, so two
 * dispatches entering one project make two trees, and `buildLinks` joins it to its dispatcher. A
 * consult session hangs off its asker by a consult line, every other one by a delegate line.
 */
export const buildTrees = (sessions: ReadonlyArray<SessionView>): Array<ProjectTree> => {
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
  for (const lead of leadsOf(sessions)) {
    const { projectId } = lead;
    if (projectId === null) {
      continue;
    }
    const nodes: Array<TreeNode> = [{ session: lead, parentId: null, via: null }];
    // parents are pushed before their children, so the list reads parent first as it grows
    for (const { session: parent } of nodes) {
      for (const child of children.get(parent.id) ?? []) {
        // a no-project child stays in the tree; a project child stays only under a same-project parent
        const stays =
          child.projectId === null ? child.noProject : child.projectId === parent.projectId;
        if (stays) {
          nodes.push({
            session: child,
            parentId: parent.id,
            via: viaOf(child),
          });
        }
      }
    }
    trees.push({ projectId, leadId: lead.id, nodes });
  }
  // grouped by project; the sort is stable, so a project's concurrent leads stay oldest first
  return trees.sort((a, b) => a.projectId - b.projectId);
};

/**
 * A session with no project that sits above the project leads it started (the chief of staff over
 * the trees it runs), or that started no lead and only no-project sessions (its kids, below). It is
 * not a lead and holds no tree of its own. One that started leads but itself hangs under a project
 * session is not a chief: it is a node in that session's tree.
 */
export interface Chief {
  readonly session: SessionView;
  /** The no-project session that dispatched it; null when it is the top one. */
  readonly parentId: string | null;
  /** The leads it dispatched itself, among the trees it was built from, in the trees' order. */
  readonly leadIds: ReadonlyArray<string>;
  /**
   * The no-project sessions hanging below it that started no lead (consultants, specialists), each
   * after its own parent, oldest first.
   */
  readonly kids: ReadonlyArray<TreeNode>;
}

/**
 * Whether a no-project session was started, through no-project sessions only, by a project
 * session: it then hangs in that session's tree rather than standing above trees as a chief.
 */
const hangsInTree = (session: SessionView, all: ReadonlyMap<string, SessionView>): boolean => {
  const seen = new Set<string>([session.id]);
  let above = dispatcherOf(session, all);
  while (above?.noProject === true && !seen.has(above.id)) {
    seen.add(above.id);
    above = dispatcherOf(above, all);
  }
  return above !== undefined && above.projectId !== null;
};

/** The no-project sessions nobody dispatched, but those `skip` names. */
const treelessChiefs = (
  sessions: ReadonlyArray<SessionView>,
  all: ReadonlyMap<string, SessionView>,
  skip: (id: string) => boolean,
): Array<string> =>
  sessions
    .filter(
      (session) =>
        session.noProject && dispatcherOf(session, all) === undefined && !skip(session.id),
    )
    .map((session) => session.id);

/**
 * The chiefs over `trees`: each `noProject` session that dispatched one of their leads, and each
 * `noProject` session above one of those, so a chief that was itself dispatched by another nests
 * under it. Pass the trees that are shown, and such a chief appears exactly while a tree under it
 * does. An orphan (project deleted, `noProject` false) was never a chief. The no-project sessions
 * below a chief that started no lead are its `kids`: those `isShown` keeps, and the ones above them.
 *
 * With `treeless`, a `noProject` session nobody dispatched that has no tree under it but dispatched
 * no-project sessions (a chief of staff running agents that need no repo) is a chief with no leads,
 * shown while it or one of its kids is. A no-project session that dispatched nothing is a
 * conversation, not a run, and is never drawn. A view of one project's trees leaves `treeless` off,
 * since such a chief is above no project.
 */
export const buildChiefs = (
  sessions: ReadonlyArray<SessionView>,
  trees: ReadonlyArray<ProjectTree>,
  isShown: (session: SessionView) => boolean = () => true,
  { treeless = false }: { readonly treeless?: boolean } = {},
): Array<Chief> => {
  const all = new Map(sessions.map((session) => [session.id, session]));
  const held = new Map<string, { session: SessionView; leadIds: Array<string> }>();
  for (const tree of trees) {
    const lead = all.get(tree.leadId);
    let above = lead === undefined ? undefined : dispatcherOf(lead, all);
    let direct = true;
    // a visited chief ends the walk, so a dispatch loop in the rows cannot spin it
    while (
      above?.noProject === true &&
      !hangsInTree(above, all) &&
      (direct || !held.has(above.id))
    ) {
      const chief = held.get(above.id) ?? { session: above, leadIds: [] };
      if (direct) {
        chief.leadIds.push(tree.leadId);
      }
      held.set(above.id, chief);
      direct = false;
      above = dispatcherOf(above, all);
    }
  }
  const children = new Map<string, Array<SessionView>>();
  for (const session of [...sessions].sort(byCreation)) {
    if (session.noProject && session.parentSessionId !== null) {
      children.set(session.parentSessionId, [
        ...(children.get(session.parentSessionId) ?? []),
        session,
      ]);
    }
  }
  // the treeless chiefs: their dispatches are all no-project ones, so no tree's walk reached them
  const alone = new Set(
    treeless ? treelessChiefs(sessions, all, (id) => held.has(id) || !children.has(id)) : [],
  );
  for (const id of alone) {
    const session = all.get(id);
    if (session !== undefined) held.set(id, { session, leadIds: [] });
  }
  // the held chiefs are not kids; a visited session ends the walk, so a dispatch loop cannot spin it
  const kidsOf = (chief: SessionView): Array<TreeNode> => {
    const below: Array<TreeNode> = [];
    const seen = new Set<string>([chief.id]);
    const queue: Array<SessionView> = [chief];
    // parents are queued before their children, so the kids read parent first
    for (const parent of queue) {
      for (const child of children.get(parent.id) ?? []) {
        if (!held.has(child.id) && !seen.has(child.id)) {
          seen.add(child.id);
          queue.push(child);
          below.push({ session: child, parentId: parent.id, via: viaOf(child) });
        }
      }
    }
    // like a tree, a kid stays while it or anything below it is shown: walking the list backwards
    // meets every child before its parent
    const kept = new Set<string>();
    for (const kid of [...below].reverse()) {
      if (isShown(kid.session) || kept.has(kid.session.id)) {
        kept.add(kid.session.id);
        if (kid.parentId !== null) {
          kept.add(kid.parentId);
        }
      }
    }
    return below.filter((kid) => kept.has(kid.session.id));
  };
  return [...held.values()]
    .sort((a, b) => byCreation(a.session, b.session))
    .map(({ session, leadIds }) => {
      const dispatcher = dispatcherOf(session, all);
      return {
        session,
        parentId: dispatcher?.noProject === true ? dispatcher.id : null,
        leadIds,
        kids: kidsOf(session),
      };
    })
    .filter(
      (chief) => !alone.has(chief.session.id) || isShown(chief.session) || chief.kids.length > 0,
    );
};

/** A line from a dispatcher in one tree to the lead it started, which heads another. */
export interface Link {
  /** The dispatcher, a node of a shown tree. */
  readonly from: string;
  /** The lead. */
  readonly to: string;
  readonly via: Via;
}

/**
 * The lines between trees: each shown lead whose dispatcher is a node of another shown tree. A lead
 * under a chief is joined by the chief's line, and one whose dispatcher is not shown has no line.
 */
export const buildLinks = (
  sessions: ReadonlyArray<SessionView>,
  trees: ReadonlyArray<ProjectTree>,
): Array<Link> => {
  const all = new Map(sessions.map((session) => [session.id, session]));
  const shown = new Set(trees.flatMap((tree) => tree.nodes.map((node) => node.session.id)));
  return trees.flatMap((tree) => {
    const lead = all.get(tree.leadId);
    const dispatcher = lead === undefined ? undefined : dispatcherOf(lead, all);
    return lead === undefined || dispatcher === undefined || !shown.has(dispatcher.id)
      ? []
      : [{ from: dispatcher.id, to: lead.id, via: viaOf(lead) }];
  });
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

/** 0 while the session is not at rest (a failure included), 1 idle, 2 finished or stopped. */
const activityTier = (session: SessionView): 0 | 1 | 2 => {
  const state = runState(session, session.parentSessionId !== null);
  if (isFinished(state)) {
    return 2;
  }
  return state === 'idle' ? 1 : 0;
};

/**
 * The Activity bar's order: running sessions on top, finished ones below, every parent still
 * before its children. Each tree is its sessions root first, each after its parent. A subtree ranks
 * as the best tier of its session and everything below it, so a finished lead with a running child
 * ranks as running and keeps that child under it. Siblings, and the trees themselves by their
 * roots, sort by that rank; equal ranks keep the order given. Each tree comes back depth first.
 */
export const orderByActivity = (
  trees: ReadonlyArray<ReadonlyArray<SessionView>>,
): Array<Array<SessionView>> => {
  const ranked = trees.flatMap((tree) => {
    const [root, ...rest] = tree;
    if (root === undefined) {
      return [];
    }
    const children = new Map<string, Array<SessionView>>();
    for (const session of rest) {
      children.set(session.parentSessionId ?? '', [
        ...(children.get(session.parentSessionId ?? '') ?? []),
        session,
      ]);
    }
    const subtree = (session: SessionView): { rank: number; rows: Array<SessionView> } => {
      const below = (children.get(session.id) ?? []).map(subtree).sort((a, b) => a.rank - b.rank);
      return {
        rank: Math.min(activityTier(session), ...below.map((child) => child.rank)),
        rows: [session, ...below.flatMap((child) => child.rows)],
      };
    };
    return [subtree(root)];
  });
  return ranked.sort((a, b) => a.rank - b.rank).map((tree) => tree.rows);
};
