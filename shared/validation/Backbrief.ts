import * as v from 'valibot';

/*
 * The backbrief a worker gives as it accepts a card (accept_task, migration 68): the task and its end
 * state in its own words, how it will do the work, and what is ambiguous, each required (the list
 * may be empty). Every text is trimmed and none may be empty.
 */
export const BACKBRIEF_CAPS = {
  confirmation: 1500,
  backbrief: 3000,
  ambiguities: 10,
  ambiguity: 500,
} as const;

export const BackbriefInputSchema = v.strictObject({
  confirmation: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, 'Required'),
    v.maxLength(BACKBRIEF_CAPS.confirmation),
  ),
  backbrief: v.pipe(
    v.string(),
    v.trim(),
    v.minLength(1, 'Required'),
    v.maxLength(BACKBRIEF_CAPS.backbrief),
  ),
  ambiguities: v.pipe(
    v.array(
      v.pipe(
        v.string(),
        v.trim(),
        v.minLength(1, 'Required'),
        v.maxLength(BACKBRIEF_CAPS.ambiguity),
      ),
    ),
    v.maxLength(BACKBRIEF_CAPS.ambiguities),
  ),
});

export type BackbriefInput = v.InferOutput<typeof BackbriefInputSchema>;

// Why an accept waited for the leader: the delegate line's back brief switch, the card's high-risk
// mark, a non-empty ambiguity list.
export const backbriefReasons = ['line', 'highRisk', 'ambiguities'] as const;
// logged: nothing waited; waiting: the card is blocked on the leader's answer; approved, rejected,
// cancelled: the leader answered (cancelled: by cancelling the card); withdrawn: the wait ended with
// no answer reaching a worker (the card left blocked some other way, or was approved when no session
// held it any more)
export const backbriefStates = [
  'logged',
  'waiting',
  'approved',
  'rejected',
  'cancelled',
  'withdrawn',
] as const;

export type BackbriefReason = (typeof backbriefReasons)[number];
export type BackbriefState = (typeof backbriefStates)[number];

// A card's latest backbrief as stored (tasks.backbrief) and read (GET /tasks/:id, read_task): what
// the worker wrote, who wrote it (the agent and its session) and when, who it waited on (the
// leader's agent, null for the owner; waitsOn null when it only was logged), why, and where it
// stands. Written by the hub alone.
export const TaskBackbriefSchema = v.object({
  confirmation: v.string(),
  backbrief: v.string(),
  ambiguities: v.array(v.string()),
  agentId: v.number(),
  sessionId: v.string(),
  at: v.string(),
  // the blockedBy the wait put on the card (Board.ts blockedByValues)
  waitsOn: v.nullable(v.picklist(['lead', 'patrick'])),
  leaderAgentId: v.nullable(v.number()),
  reasons: v.array(v.picklist(backbriefReasons)),
  state: v.picklist(backbriefStates),
});

export type TaskBackbrief = v.InferOutput<typeof TaskBackbriefSchema>;
