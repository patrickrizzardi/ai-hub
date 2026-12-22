import { forgetNoteInjections } from '../notes';
import { forgetRuleInjections } from './ruleInjections';
import { onTurnEnd } from './turns';
import type { TurnEnded } from './turns';

interface Carried {
  ruleIds: Array<number>;
  noteIds: Array<number>;
}

const carriedBySession = new Map<string, Map<string, Carried>>();

export const noteCarried = (sessionId: string, messageId: string, carried: Carried): void => {
  if (carried.ruleIds.length === 0 && carried.noteIds.length === 0) return;
  const carriedByMessage = carriedBySession.get(sessionId) ?? new Map<string, Carried>();
  carriedByMessage.set(messageId, carried);
  carriedBySession.set(sessionId, carriedByMessage);
};

const giveBack = async (sessionId: string, carried: Array<Carried>): Promise<void> => {
  const ruleIds = carried.flatMap((one) => one.ruleIds);
  const noteIds = carried.flatMap((one) => one.noteIds);
  try {
    if (ruleIds.length > 0) await forgetRuleInjections(sessionId, ruleIds);
  } catch (error) {
    console.error(`Giving back dropped relevance rules for session ${sessionId} failed`, error);
  }
  if (noteIds.length === 0) return;
  const forgotten = await forgetNoteInjections(sessionId, noteIds);
  if (!forgotten.ok) {
    console.error(
      `Giving back dropped relevance notes for session ${sessionId} failed`,
      forgotten.error,
    );
  }
};

const droppedIdsOf = ({ interrupted, result, failedUndeliveredIds }: TurnEnded): Array<string> => {
  if (result === null) return failedUndeliveredIds;
  if (interrupted || !result.cancelled) return [];
  return [
    ...result.undelivered.map(({ id }) => id),
    ...(result.unopened === undefined ? [] : [...result.unopened.carried, result.unopened.id]),
  ];
};

onTurnEnd((ended) => {
  const { sessionId, interrupted } = ended;
  const carriedByMessage = carriedBySession.get(sessionId);
  const droppedIds = droppedIdsOf(ended);
  if (interrupted) {
    for (const id of droppedIds) carriedByMessage?.delete(id);
  } else {
    carriedBySession.delete(sessionId);
  }
  const dropped = droppedIds.flatMap((id) => carriedByMessage?.get(id) ?? []);
  if (dropped.length > 0) giveBack(sessionId, dropped).catch(console.error);
});
