import type { NoteAttributes } from '../../../shared/validation/Note';
import type { RuleAttributes } from '../../../shared/validation/Rule';
import { withNotes } from '../claude/context/relevanceNotes';
import { withRules } from '../claude/context/relevanceRules';
import { recordNoteInjections } from '../notes/injections';
import { recordModelCall } from '../modelCalls/modelCalls';
import type { ModelCallRow } from '../modelCalls/modelCalls';
import { runPick } from '../relevance/picker';
import type { PickRecord, RulePicker } from '../relevance/picker';
import { modelCallPurpose } from '../../../shared/validation/ModelCall';
import { accountForTurn } from './account';
import { recordRuleInjections } from './ruleInjections';

/*
 * The relevance-triggered rules and notes a user's message brings, decided and attached by the hub before
 * the message is handed to the agent (dispatch.ts), the same way for a message that starts a turn
 * and one that goes into a running turn. The agent keeps working while the picker runs: nothing
 * here touches the running turn.
 *
 * The picker (relevance/picker.ts) is shown the agent's RELEVANCE rules by name and description in
 * one call, and its RELEVANCE notes in its audience (notes/audience.ts) by title and reading
 * condition in another, each with the user's message and the name of the session's project (or
 * "no project"). The two calls run at the same time, under the same cap, and fail on their own: a notes call that times out or fails
 * leaves the rules' picks standing, and the reverse. Chief chose two pickers over one on
 * 2026-12-08 (card #1695). What they pick is recorded as sent in the session first (sessions/ruleInjections.ts, notes/injections.ts), and only the rules
 * and notes this call recorded are appended, so a rule or note already in the conversation is not
 * sent again, a resume and two messages at once included. The rules block comes first, then the
 * notes blocks (claude/context/relevanceNotes.ts). A record that fails appends nothing of its
 * kind: the message goes out as the user wrote it, and the item is sent with the next message that
 * picks it and records. A call that times out or fails brings none of its kind.
 *
 * A call is made only for a kind the agent has: no rules call without a RELEVANCE rule, no notes
 * call without a RELEVANCE note in its audience, and no call at all when the sender asked to skip
 * the picker (skipRelevance on the socket message, for a continuation of the same task) or when
 * RELEVANCE_PICKER is `off`. Every call writes one modelCalls row (migration 21), a timeout or a
 * failure included, after the message has been handed over: purpose `relevance` for the rules call
 * and `relevance-notes` for the notes call, so the Usage page's rule figures are the rules'
 * alone. A row that fails to write is logged and changes nothing else.
 *
 * RELEVANCE_PICKER: `off` (any case) turns the picker off for the whole process; unset or anything
 * else leaves it on. Read on every message, so a test or an operator can switch it without a
 * restart; compose.yml passes it from the root .env.
 */

export const relevancePickerEnabled = (): boolean =>
  (Bun.env['RELEVANCE_PICKER'] ?? '').trim().toLowerCase() !== 'off';

type RelevantRule = Pick<RuleAttributes, 'id' | 'userId' | 'name' | 'description' | 'content'>;

export type RelevantNote = Pick<
  NoteAttributes,
  'id' | 'userId' | 'title' | 'readWhen' | 'body' | 'share'
>;

export interface RelevanceInput {
  userId: number;
  agentId: number;
  sessionId: string;
  // what the user wrote
  text: string;
  // the agent's RELEVANCE rules, loaded as its owner's own
  rules: Array<RelevantRule>;
  // the agent's RELEVANCE notes in its audience, read from the session's own agent, user and
  // project (loadRelevanceNotes), never from the message
  notes: Array<RelevantNote>;
  projectName: string | null;
  skip: boolean;
}

export interface PickedMessage {
  // what the agent receives: the user's text, then the rules and then the notes appended to it
  text: string;
  // the rules appended, in the order sent
  injected: Array<{ id: number; name: string }>;
  injectedNoteIds: Array<number>;
  // writes the usage row of the pick, if one ran; never throws
  track: () => Promise<void>;
}

const nothingToTrack = async (): Promise<void> => Promise.resolve();

const recordFresh = async (
  sessionId: string,
  picked: Array<RelevantRule>,
): Promise<Set<number>> => {
  if (picked.length === 0) return new Set();
  try {
    return await recordRuleInjections(sessionId, picked);
  } catch (error) {
    console.error(`Recording relevance rules for session ${sessionId} failed`, error);
    return new Set();
  }
};

const recordFreshNotes = async (
  sessionId: string,
  picked: Array<RelevantNote>,
): Promise<Set<number>> => {
  if (picked.length === 0) return new Set();
  const recorded = await recordNoteInjections(sessionId, picked);
  if (recorded.ok) return recorded.value;
  console.error(`Recording relevance notes for session ${sessionId} failed`, recorded.error);
  return new Set();
};

const usageRow = (
  input: RelevanceInput,
  purpose: ModelCallRow['purpose'],
  pick: PickRecord,
  shown: {
    ruleCount: number;
    noteCount: number;
    injectedRuleIds: Array<number>;
    injectedNoteIds: Array<number>;
  },
): ModelCallRow => ({
  purpose,
  userId: input.userId,
  agentId: input.agentId,
  sessionId: input.sessionId,
  model: pick.model,
  outcome: pick.outcome,
  timeoutMs: pick.timeoutMs,
  latencyMs: pick.latencyMs,
  inputTokens: pick.usage?.inputTokens ?? null,
  cacheWriteTokens: pick.usage?.cacheWriteTokens ?? null,
  cacheReadTokens: pick.usage?.cacheReadTokens ?? null,
  outputTokens: pick.usage?.outputTokens ?? null,
  estimatedUsd: pick.usage?.estimatedUsd ?? null,
  ruleCount: shown.ruleCount,
  pickedRuleIds: pick.ruleIds,
  injectedRuleIds: shown.injectedRuleIds,
  noteCount: shown.noteCount,
  pickedNoteIds: pick.noteIds,
  injectedNoteIds: shown.injectedNoteIds,
});

const recordQuietly = async (sessionId: string, row: ModelCallRow): Promise<void> => {
  try {
    await recordModelCall(row);
  } catch (error) {
    console.error(`Recording the ${row.purpose} pick of session ${sessionId} failed`, error);
  }
};

export const pickRelevantRules = async (
  input: RelevanceInput,
  picker: RulePicker,
): Promise<PickedMessage> => {
  const { rules, notes, text, projectName } = input;
  if (input.skip || (rules.length === 0 && notes.length === 0) || !relevancePickerEnabled()) {
    return { text, injected: [], injectedNoteIds: [], track: nothingToTrack };
  }
  // the picks run on the account the session's next turn would (account.ts); asked for once, by
  // whichever call needs it first, and a failure to get it fails both calls, never the message
  const turnToken: { asked?: Promise<string> } = {};
  const token = async (): Promise<string> => {
    turnToken.asked ??= accountForTurn(input.userId, input.sessionId).then(
      (account) => account.token,
    );
    return turnToken.asked;
  };
  // runPick never throws, so one call failing never reaches the other
  const [rulePick, notePick] = await Promise.all([
    rules.length === 0
      ? null
      : runPick(
          picker,
          text,
          rules.map(({ id, name, description }) => ({ id, name, description })),
          { token, notes: [], projectName },
        ),
    notes.length === 0
      ? null
      : runPick(picker, text, [], {
          token,
          projectName,
          notes: notes.map(({ id, title, readWhen }) => ({ id, title, readWhen })),
        }),
  ]);
  const picked = rules.filter((rule) => rulePick?.ruleIds.includes(rule.id) === true);
  const recorded = await recordFresh(input.sessionId, picked);
  const fresh = picked.filter((rule) => recorded.has(rule.id));
  const pickedNotes = notes.filter((note) => notePick?.noteIds.includes(note.id) === true);
  const recordedNotes = await recordFreshNotes(input.sessionId, pickedNotes);
  const freshNotes = pickedNotes.filter((note) => recordedNotes.has(note.id));
  const sent = withNotes(withRules(text, fresh), freshNotes);
  const track = async (): Promise<void> => {
    await Promise.all([
      rulePick === null
        ? undefined
        : recordQuietly(
            input.sessionId,
            usageRow(input, modelCallPurpose.RELEVANCE, rulePick, {
              ruleCount: rules.length,
              noteCount: 0,
              injectedRuleIds: fresh.map((rule) => rule.id),
              injectedNoteIds: [],
            }),
          ),
      notePick === null
        ? undefined
        : recordQuietly(
            input.sessionId,
            usageRow(input, modelCallPurpose.RELEVANCE_NOTES, notePick, {
              ruleCount: 0,
              noteCount: notes.length,
              injectedRuleIds: [],
              injectedNoteIds: freshNotes.map((note) => note.id),
            }),
          ),
    ]);
  };
  return {
    text: sent,
    // the order withRules sends them in
    injected: [...fresh]
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .map(({ id, name }) => ({ id, name })),
    injectedNoteIds: freshNotes.map((note) => note.id),
    track,
  };
};
