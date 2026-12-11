import type { OwnerAskAnswer } from './ownerAskModel';

const squeezed = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim().toLowerCase();

const QUOTE_MAX_CHARACTERS = 300;

export const refusalText = (words: string | null): string => {
  const said = words === null ? '' : ` (his words: "${words}")`;
  return (
    `Refused: Chief already decided this${said}. Do the work; put progress on the card. ` +
    'A card blocked on Chief is only for a decision he never made.'
  );
};

const verifiedQuote = (
  words: string | null,
  ownerMessages: ReadonlyArray<string>,
): string | null => {
  if (words === null) return null;
  const wanted = squeezed(words);
  if (wanted === '' || wanted.length > QUOTE_MAX_CHARACTERS) return null;
  const found = ownerMessages.some((message) => squeezed(message).includes(wanted));
  return found ? words.trim() : null;
};

export const refusalFor = (
  answer: OwnerAskAnswer,
  ownerMessages: ReadonlyArray<string>,
): string | null => {
  if (answer.verdict === 'inform') return refusalText(null);
  if (answer.verdict === 'pass') return null;
  const quote = verifiedQuote(answer.words, ownerMessages);
  return quote === null ? null : refusalText(quote);
};
