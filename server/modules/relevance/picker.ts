/*
 * Which of an agent's RELEVANCE rules and notes a user's message calls for, decided by model calls
 * that read each rule's name and description and each note's title and reading condition (never a
 * content or a body) next to the message. Rules and notes are picked by separate calls, one for
 * each kind, run side by side (sessions/relevance.ts), so the notes index never sits in the
 * prompt that picks rules (Chief, 2026-12-08). A call carries rules or notes, not both. The hub
 * runs them before it hands a message to the agent, for a new turn and a mid-turn message alike
 * (sessions/relevance.ts sends what they pick).
 *
 * RulePicker is the seam: one model behind it (haikuPicker.ts), and a model swap rewrites only
 * that file. A picker answers with the ids it picked, every one of them among the rules or notes
 * it was given, and with what the call used; it throws when it has no answer, and it stops when
 * `signal` aborts.
 *
 * runPick wraps any picker the same way: a hard cap (the picker's own timeoutMs) on how long the
 * message waits, and failing open, so a picker that times out, throws or ignores its signal costs
 * the message nothing but the wait. What it returns is everything a usage row records
 * (modelCalls/modelCalls.ts), and never the message.
 */

// A rule as the picker sees it.
export interface IndexedRule {
  id: number;
  name: string;
  description: string;
}

// A RELEVANCE note as the picker sees it: its title and its reading condition, never its body. The
// picker names it as `n<id>` (haikuPicker.ts), so a note id and a rule id can never be taken for each other.
export interface IndexedNote {
  id: number;
  title: string;
  readWhen: string;
}

// What one model call used, as the SDK reports it. estimatedUsd is the SDK's estimate from a
// price table bundled with it, not a bill; null when the call reported none.
export interface PickUsage {
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  estimatedUsd: number | null;
}

export interface PickAnswer {
  ruleIds: Array<number>;
  // the notes picked, as note ids; absent on a rules call
  noteIds?: Array<number>;
  // the model id that answered, as the SDK names it; null when it named none
  model: string | null;
  usage: PickUsage | null;
}

// A picker's failure that still knows what the call used, such as an answer that was not JSON.
export class PickFailure extends Error {
  override readonly name = 'PickFailure';
  constructor(
    message: string,
    readonly model: string | null,
    readonly usage: PickUsage | null,
  ) {
    super(message);
  }
}

// What a pick needs beyond the message and the rules.
export interface PickCall {
  token: () => Promise<string>;
  notes: Array<IndexedNote>;
  projectName: string | null;
}

export interface RulePicker {
  // the model a usage row names when the call itself named none
  model: string;
  // how long a message may wait for this picker before it goes out with no picks
  timeoutMs: number;
  // `token` gives the Claude token the call runs on (the session's account, sessions/account.ts);
  // it is asked for inside the pick, so a token that cannot be had fails the pick, never the message.
  // `notes` are the agent's RELEVANCE notes in its audience, given on a notes call, which is made
  // with no rules; a rules call is made with no notes.
  pick: (
    message: string,
    rules: Array<IndexedRule>,
    signal: AbortSignal,
    call: PickCall,
  ) => Promise<PickAnswer>;
}

export type PickOutcome = 'ok' | 'timeout' | 'error';

export interface PickRecord {
  outcome: PickOutcome;
  // empty unless outcome is ok
  ruleIds: Array<number>;
  noteIds: Array<number>;
  model: string;
  timeoutMs: number;
  latencyMs: number;
  usage: PickUsage | null;
}

const TIMED_OUT = Symbol('timed out');

/*
 * Runs one pick and never throws: a timeout or a failure is an outcome with no picks. The race
 * with the timer is what holds the cap, so a picker that never settles still lets the message go
 * at timeoutMs; aborting the signal then tells it to stop spending.
 */
export const runPick = async (
  picker: RulePicker,
  message: string,
  rules: Array<IndexedRule>,
  { token, notes, projectName }: PickCall,
): Promise<PickRecord> => {
  const started = performance.now();
  const abort = new AbortController();
  const timedOut = Promise.withResolvers<typeof TIMED_OUT>();
  const timer = setTimeout(() => {
    timedOut.resolve(TIMED_OUT);
    abort.abort();
  }, picker.timeoutMs);
  const record = (outcome: PickOutcome, answer?: Partial<PickAnswer>): PickRecord => ({
    outcome,
    ruleIds: outcome === 'ok' ? (answer?.ruleIds ?? []) : [],
    noteIds: outcome === 'ok' ? (answer?.noteIds ?? []) : [],
    model: answer?.model ?? picker.model,
    timeoutMs: picker.timeoutMs,
    latencyMs: Math.round(performance.now() - started),
    usage: answer?.usage ?? null,
  });
  try {
    const picking = picker.pick(message, rules, abort.signal, { token, notes, projectName });
    // a pick that loses the race still settles later; its rejection is nobody's to handle
    picking.catch(() => undefined);
    const answer = await Promise.race([picking, timedOut.promise]);
    if (answer === TIMED_OUT) return record('timeout');
    const knownRules = new Set(rules.map((rule) => rule.id));
    const knownNotes = new Set(notes.map((note) => note.id));
    return record('ok', {
      ...answer,
      ruleIds: answer.ruleIds.filter((id) => knownRules.has(id)),
      noteIds: (answer.noteIds ?? []).filter((id) => knownNotes.has(id)),
    });
  } catch (error) {
    if (abort.signal.aborted) return record('timeout');
    console.error('Picking relevance rules failed', error);
    return record('error', error instanceof PickFailure ? error : {});
  } finally {
    clearTimeout(timer);
  }
};
