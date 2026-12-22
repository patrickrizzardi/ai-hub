import type { SDKMessage, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import type { SessionEventBody } from '../../../shared/validation/SessionEvent';

/*
 * Notices a turn owes its session when the CLI did something the result does not say. Two things
 * happen without the result changing: the CLI's safety classifier stops a request (the turn still
 * ends `completed` with isError false, and the CLI may carry on with a fallback model), and a turn
 * ends up on a model other than the one it asked for. The stream shows both, and startTurn turns
 * what it saw into one turnNotice event (shared/validation/SessionEvent.ts) and a warning in the
 * log, with model names and the session id only, never message text.
 *
 * What counts, and where it is read:
 *  - a classifier stop: a `model_refusal_fallback` or `model_refusal_no_fallback` system message
 *    (the CLI stopped a request with stop_reason refusal, with or without a retry on a fallback
 *    model), or a result whose `safety_stops` is above 0. That field is not in the SDK's types: it
 *    is the CLI's own running count of safety stops in this process, and a hub turn is one process.
 *  - a model change: the turn's usage names a model other than the one the CLI resolved the
 *    request to, which its init message reports (the agent's `sonnet` is not a name the usage
 *    uses). The usage read is `model_usage_since_last_result` (also not in the types) when the
 *    result has it, because `modelUsage` is cumulative and on a resumed session still names every
 *    model the session ever used; without it, `modelUsage`.
 * A classifier stop that fell back to another model is one notice, the stop, carrying the model it
 * fell back to; a model change is its own notice only when no stop was seen.
 *
 * Detection of a classifier stop is checked against stream fixtures only: no stop could be
 * provoked in a live run (the documented refusal test string did not trigger one on sonnet 5.5).
 */

type TurnNotice = Extract<SessionEventBody, { type: 'turnNotice' }>;

// Fixed text per kind, safe to show: no model output and nothing the user wrote. A cacheMiss
// notice carries numbers, so its text is built where it is decided (cacheMiss.ts).
const sentences: Record<Exclude<TurnNotice['kind'], 'cacheMiss' | 'usageUnrecorded'>, string> = {
  classifierStop: 'A safety check stopped this request, so the answer may be incomplete.',
  modelChanged: 'This turn ran on a different model than the agent asked for.',
  stalled:
    'Nothing arrived from the agent for too long while no tool call was running, so the hub stopped this run.',
};

export interface ModelWatch {
  // takes every message of the stream; ignores the ones that carry nothing about models
  note: (message: SDKMessage) => void;
  // the notice the turn owes, from what was noted and the result; null when it owes none
  noticeFor: (result: SDKResultMessage) => TurnNotice | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The CLI's count of safety stops this process saw; 0 where the result does not carry it.
const safetyStops = (result: SDKResultMessage): number =>
  'safety_stops' in result && typeof result.safety_stops === 'number' ? result.safety_stops : 0;

// The models this turn's calls ran on.
const modelsUsed = (result: SDKResultMessage): Array<string> => {
  const turn =
    'model_usage_since_last_result' in result ? result.model_usage_since_last_result : null;
  return Object.keys(isRecord(turn) ? turn : result.modelUsage);
};

// The same model however it is spelled: the CLI may name a model's long-context mode with a
// bracketed suffix on one message and not on another.
const bare = (model: string): string => model.replace(/\[[^\]]*\]$/, '');

export const createModelWatch = (): ModelWatch => {
  let requested: string | null = null;
  let stopped: { original: string | null; fallback: string | null } | null = null;

  const note: ModelWatch['note'] = (message) => {
    if (message.type !== 'system') return;
    if (message.subtype === 'init') {
      requested = message.model;
    } else if (message.subtype === 'model_refusal_fallback') {
      stopped = { original: message.original_model, fallback: message.fallback_model };
    } else if (message.subtype === 'model_refusal_no_fallback') {
      stopped = { original: message.original_model, fallback: null };
    }
  };

  const noticeFor: ModelWatch['noticeFor'] = (result) => {
    const others =
      requested === null
        ? []
        : modelsUsed(result).filter((model) => bare(model) !== bare(requested ?? ''));
    if (stopped !== null || safetyStops(result) > 0) {
      return {
        type: 'turnNotice',
        kind: 'classifierStop',
        requestedModel: stopped?.original ?? requested,
        actualModel: stopped?.fallback ?? others[0] ?? null,
        message: sentences.classifierStop,
      };
    }
    if (requested !== null && others.length > 0) {
      return {
        type: 'turnNotice',
        kind: 'modelChanged',
        requestedModel: requested,
        actualModel: others[0] ?? null,
        message: sentences.modelChanged,
      };
    }
    return null;
  };

  return { note, noticeFor };
};

/*
 * The notice for a run the stall watchdog stopped (runWatch.ts). It says nothing about models, so
 * both model fields are null. It goes out on its own, after any classifierStop or modelChanged
 * notice the same run owes.
 */
export const stallNotice = (): TurnNotice => ({
  type: 'turnNotice',
  kind: 'stalled',
  requestedModel: null,
  actualModel: null,
  message: sentences.stalled,
});

export const unrecordedUsageNotice = (resultUuids: Array<string>): TurnNotice => ({
  type: 'turnNotice',
  kind: 'usageUnrecorded',
  requestedModel: null,
  actualModel: null,
  message: `The usage of ${resultUuids.length === 1 ? 'result' : 'results'} ${resultUuids.join(', ')} could not be recorded, so this session's cost reads low by ${resultUuids.length === 1 ? 'that result' : 'those results'}.`,
});
