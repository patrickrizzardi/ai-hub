import { accountForTurn } from './account';
import { haikuOwnerAskModel } from './ownerAskModel';
import type { OwnerAskCard, OwnerAskModel } from './ownerAskModel';
import { refusalFor } from './ownerAskRefusal';
import { recentOwnerWords } from './ownerWords';

const TIMED_OUT = Symbol('timed out');

export const refuseOrderedAsk = async (
  caller: { userId: number; sessionId: string },
  card: OwnerAskCard,
  model: OwnerAskModel = haikuOwnerAskModel,
): Promise<string | null> => {
  const abort = new AbortController();
  const timedOut = Promise.withResolvers<typeof TIMED_OUT>();
  const timer = setTimeout(() => {
    timedOut.resolve(TIMED_OUT);
    abort.abort();
  }, model.timeoutMs);
  try {
    const checking = (async (): Promise<string | null> => {
      const ownerMessages = await recentOwnerWords(caller.userId, caller.sessionId);
      const answer = await model.classify(
        card,
        ownerMessages,
        abort.signal,
        async () => (await accountForTurn(caller.userId, caller.sessionId)).token,
      );
      return refusalFor(answer, ownerMessages);
    })();
    checking.catch(() => undefined);
    const refusal = await Promise.race([checking, timedOut.promise]);
    if (refusal === TIMED_OUT) {
      console.error(`Checking the owner ask of session ${caller.sessionId} timed out; it passes`);
      return null;
    }
    return refusal;
  } catch (error) {
    console.error(`Checking the owner ask of session ${caller.sessionId} failed; it passes`, error);
    return null;
  } finally {
    clearTimeout(timer);
  }
};
