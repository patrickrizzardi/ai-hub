/*
 * The tool calls each session's running turn has open, from the turn's own events (turnStarter.ts
 * feeds toolUse and toolResult in), so the hub can say what a session is doing now (the Stop and Kill
 * dialogs, controlsPreview.ts) and act when a call ends (Pause, "let this finish": atToolBoundary).
 * Only the main loop's calls are seen (claude/toolEvents.ts leaves a subagent's out); a call is open
 * from the moment its block starts streaming to its result, as the run watch counts it
 * (claude/runWatch.ts). A session's turn that ends forgets its calls. Process memory like the turns;
 * this file imports nothing, so the turn registry (turns.ts) can use it.
 */

export interface OpenToolCall {
  id: string;
  name: string;
  label: string;
  // ISO text; the CLI's time once the whole call is known, the hub's clock before
  startedAt: string;
}

// What runs once, at the next boundary: the session has no tool call open after a result came in.
// `atEnd` also runs it when the turn ends first, with no boundary reached.
interface BoundaryAction {
  run: () => void;
  atEnd: boolean;
}

const open = new Map<string, Map<string, OpenToolCall>>();
const boundaryActions = new Map<string, Set<BoundaryAction>>();

type ChangeListener = (sessionId: string) => void;

const changeListeners = new Set<ChangeListener>();

// Told after a session's open calls change (a call opened, closed, or all forgotten).
export const onToolCallsChange = (listener: ChangeListener): void => {
  changeListeners.add(listener);
};

const changed = (sessionId: string): void => {
  for (const listener of changeListeners) {
    try {
      listener(sessionId);
    } catch (error) {
      console.error('A tool call listener failed', error);
    }
  }
};

// A call opened, or announced again whole with its label and the CLI's time.
export const noteToolUse = (sessionId: string, call: OpenToolCall): void => {
  const calls = open.get(sessionId) ?? new Map<string, OpenToolCall>();
  open.set(sessionId, calls);
  calls.set(call.id, call);
  changed(sessionId);
};

const runActions = (sessionId: string, atEnd: boolean): void => {
  const actions = boundaryActions.get(sessionId);
  if (actions === undefined) return;
  for (const action of [...actions]) {
    if (atEnd && !action.atEnd) {
      actions.delete(action);
      continue;
    }
    actions.delete(action);
    try {
      action.run();
    } catch (error) {
      console.error(`A boundary action of session ${sessionId} failed`, error);
    }
  }
  if (actions.size === 0) boundaryActions.delete(sessionId);
};

/*
 * A call's result came in. When it leaves no call open, the session is at a tool boundary and the
 * actions waiting for one run, on the next tick: the result's own event has then gone out, and what
 * an action stops starts no new step first.
 */
export const noteToolResult = (sessionId: string, id: string): void => {
  const calls = open.get(sessionId);
  if (calls === undefined || !calls.delete(id)) return;
  if (calls.size === 0) {
    open.delete(sessionId);
    setImmediate(() => {
      if (!open.has(sessionId)) runActions(sessionId, false);
    });
  }
  changed(sessionId);
};

// The session's turn ended: its calls are forgotten, and the actions that asked for the end run.
export const forgetToolCalls = (sessionId: string): void => {
  const had = open.delete(sessionId);
  runActions(sessionId, true);
  if (had) changed(sessionId);
};

// The session's oldest open call (the one that has run longest); null when none is open.
export const currentToolCall = (sessionId: string): OpenToolCall | null => {
  let oldest: OpenToolCall | null = null;
  for (const call of open.get(sessionId)?.values() ?? []) {
    if (oldest === null || call.startedAt < oldest.startedAt) oldest = call;
  }
  return oldest;
};

export const hasToolCall = (sessionId: string): boolean => (open.get(sessionId)?.size ?? 0) > 0;

/*
 * Runs `run` once the session next has no tool call open after a result, or, with `atEnd`, when its
 * turn ends first. Returns what withdraws it. It never runs at once: a caller that wants "now when
 * none is open" checks hasToolCall itself.
 */
export const atToolBoundary = (
  sessionId: string,
  run: () => void,
  { atEnd }: { atEnd: boolean },
): (() => void) => {
  const action: BoundaryAction = { run, atEnd };
  const actions = boundaryActions.get(sessionId) ?? new Set<BoundaryAction>();
  boundaryActions.set(sessionId, actions);
  actions.add(action);
  return () => {
    actions.delete(action);
    if (actions.size === 0 && boundaryActions.get(sessionId) === actions) {
      boundaryActions.delete(sessionId);
    }
  };
};
