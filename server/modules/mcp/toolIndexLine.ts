import { escapePromptText } from '../notes';

const MAX_WHEN_TO_USE_CHARS = 160;
const FIRST_SENTENCE_END = /^(.*?[.!?])(?:\s|$)/s;

export const remoteToolLine = (listedName: string, description: string | undefined): string => {
  const flat = (description ?? '').trim().replaceAll(/\s+/g, ' ');
  if (flat === '') return `- ${listedName}`;
  const sentence = FIRST_SENTENCE_END.exec(flat)?.[1] ?? flat;
  const cut =
    sentence.length > MAX_WHEN_TO_USE_CHARS
      ? `${sentence.slice(0, MAX_WHEN_TO_USE_CHARS - 1)}…`
      : sentence;
  return `- ${listedName}: ${escapePromptText(cut)}`;
};
