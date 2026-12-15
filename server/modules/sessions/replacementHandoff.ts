import * as v from 'valibot';
import { issuesText } from '../validation/issueText';
import { TEXT_MAX, Text } from '../../../shared/planning/answers';

/*
 * The handoff a replacement dispatch (dispatch_agent with replacesSessionId) carries beside its
 * brief: what the new session needs from the one it replaces, in three fields. Each is a
 * non-empty text of at most HANDOFF_FIELD_MAX characters, the same Text plan_answer checks its
 * free-text fields with (shared/planning/answers.ts), and a refusal reads the same way: the
 * field's path, then why ("handoff.traps: Required"). It reaches the new session's first message
 * as three labelled sections after the worktree-takeover note (childStart.ts).
 */
export const HANDOFF_FIELD_MAX = TEXT_MAX;

export const CARRIED_CONVERSATION_TOKENS = 45_000;
export const CHARACTERS_PER_TOKEN = 4;

export const HandoffSchema = v.strictObject({ state: Text, remaining: Text, traps: Text });

export type Handoff = v.InferOutput<typeof HandoffSchema>;

// The session a new one replaces and what its dispatcher says it left: neither without the other.
export interface Replaced {
  sessionId: string;
  handoff: Handoff;
}

// The handoff trimmed as plan_answer trims its text, or why it is refused (the failing field named).
// O(total text length) time and memory.
export const parseHandoff = (given: unknown): { handoff: Handoff } | { refused: string } => {
  if (given === undefined) {
    return {
      refused:
        'handoff: Required with replacesSessionId (state, remaining and traps, each a non-empty text).',
    };
  }
  const result = v.safeParse(v.object({ handoff: HandoffSchema }), { handoff: given });
  if (result.success) return { handoff: result.output.handoff };
  return { refused: issuesText(result.issues, 'handoff') };
};

// The headers of the handoff text: whose words it is depends on who wrote it. A replacement
// dispatch's is the dispatcher's; a hand-off's (handOff.ts) is the successor's own predecessor's.
export const DISPATCHER_HANDOFF_HEADER =
  'Handoff from the agent that dispatched you, about the session you replace (its words, not the hub’s):';
export const PREDECESSOR_HANDOFF_HEADER =
  'Handoff from the session you replace (your own predecessor; its words, not the hub’s):';

// Whether a text is the first message of a hand-off or replacement successor: the conversation of
// earlier sessions and the handoff in one block, which nobody typed as a whole.
export const isHandoffWrapper = (text: string): boolean =>
  text.includes(PREDECESSOR_HANDOFF_HEADER) || text.includes(DISPATCHER_HANDOFF_HEADER);

// The original brief in a hand-off successor's first message: the text of the dispatch_agent call
// that started the chain, exactly as given and labelled with whose words it is (the dispatcher's,
// not the hub's), or one line saying none is recorded (a session the owner started, or a row from
// before migration 128). Only the brief the chain started with, never a later message.
export const BRIEF_HEADER =
  'The brief the agent that dispatched you gave the first session of your chain, word for word (its words, not the hub’s; later messages from it are not included):';
export const NO_BRIEF_TEXT =
  'No original brief is recorded for your chain: its first session was started by the owner, or before briefs were kept.';
export const originalBriefText = (brief: string | null): string =>
  brief === null ? NO_BRIEF_TEXT : `${BRIEF_HEADER}\n${brief}`;

// The sections the new session's first message ends with. The text is another session's, not the
// hub's, so it is labelled with its writer (`header`) and left outside the hub's own message block.
export const handoffText = ({ state, remaining, traps }: Handoff, header: string): string =>
  [
    header,
    `State (branch, head SHA, pushed or not, uncommitted work, verified and unverified, jobs run with their results and where their output is, every id in full, what waits on someone else):\n${state}`,
    `Remaining (the work left to do, including any job that has not run to its end, what the task is for and what proves it done, the deciding words quoted):\n${remaining}`,
    `Traps (pitfalls already hit or known):\n${traps}`,
  ].join('\n\n');
