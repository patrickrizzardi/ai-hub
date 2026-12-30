import { clipped } from '../clipText';
import { escapePromptText } from '../notes';

const MAX_WHEN_TO_USE_CHARS = 160;
const FIRST_SENTENCE_END = /^(.*?[.!?])(?:\s|$)/s;

export const remoteToolLine = (listedName: string, description: string | undefined): string => {
  const flat = (description ?? '').trim().replaceAll(/\s+/g, ' ');
  if (flat === '') return `- ${listedName}`;
  const sentence = FIRST_SENTENCE_END.exec(flat)?.[1] ?? flat;
  const cut = clipped(sentence, MAX_WHEN_TO_USE_CHARS);
  return `- ${listedName}: ${escapePromptText(cut)}`;
};
