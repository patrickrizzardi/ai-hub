import { accountForTurn } from './account';
import { haikuOwnerAskModel } from './ownerAskModel';
import type { OwnerAskCard, OwnerAskModel } from './ownerAskModel';
import { recentOwnerWords } from './ownerWords';

const squeezed = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim().toLowerCase();

const QUOTE_MAX_CHARACTERS = 300;

export const refusalText = (words: string | null): string => {
  const said = words === null ? '' : ` (his words: "${words}")`;
  return (
    `Refused: Chief already decided this${said}. Do the work; put progress on the card. ` +
    'A card blocked on Chief is only for a decision he never made.'
  );
};

const quotedWords = (words: string | null, ownerMessages: ReadonlyArray<string>): string | null => {
  if (words === null) return null;
  const wanted = squeezed(words);
  if (wanted === '' || wanted.length > QUOTE_MAX_CHARACTERS) return null;
  const found = ownerMessages.find((message) => squeezed(message).includes(wanted));
  return found === undefined ? null : words.trim();
};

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
      return answer.verdict === 'refuse'
        ? refusalText(quotedWords(answer.words, ownerMessages))
        : null;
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
