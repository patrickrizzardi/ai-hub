import type { TranscriptEntry } from '../api/types';
import type { ToolCall } from './tools';

/** The observer's suggest tool, as the transcript names it. */
export const suggestTool = 'mcp__hub__suggest';

const sentPattern = /^Suggestion sent to session (\S+) \((.*)\)\.$/;

/** Who a finished suggest call reached, read from its result ("Suggestion sent to session <id> (<agent>)."). */
export const suggestTarget = (
  call: ToolCall,
): { readonly sessionId: string; readonly agentName: string } | null => {
  const match = call.result?.ok === true ? sentPattern.exec(call.result.output.trim()) : null;
  const [, sessionId, agentName] = match ?? [];
  return sessionId === undefined || agentName === undefined ? null : { sessionId, agentName };
};

/**
 * The suggestion a hub message carries, when `entry` is one an observer session sent: the hub's
 * wrapping is already cut off the text, so the first line is the hub's "A suggestion from the
 * observer …" sentence and the rest is the observer's words.
 */
export const suggestionText = (
  entry: TranscriptEntry,
  observerSessionId: string,
): string | null => {
  if (
    entry.type !== 'message' ||
    entry.role !== 'user' ||
    entry.from?.kind !== 'session' ||
    entry.from.sessionId !== observerSessionId
  ) {
    return null;
  }
  const [, ...words] = entry.text.split('\n');
  return words.join('\n').trim();
};

export interface SuggestionInfo {
  readonly targetSessionId: string;
  readonly targetName: string;
  /** What the observer wrote; null while the target's messages have not loaded or hold no match. */
  readonly text: string | null;
}

/**
 * The observer's suggest calls matched to the words they sent. A suggestion is stored in the
 * transcript of the session it reached, not in the observer's own, so the nth call to a session
 * pairs with the nth suggestion that session received from this observer.
 */
export const suggestionsOfCalls = (
  calls: ReadonlyArray<ToolCall>,
  sentTo: ReadonlyMap<string, ReadonlyArray<string>>,
): ReadonlyMap<string, SuggestionInfo> => {
  const seen = new Map<string, number>();
  const infos = new Map<string, SuggestionInfo>();
  for (const call of calls) {
    const target = call.name === suggestTool ? suggestTarget(call) : null;
    if (target !== null) {
      const nth = seen.get(target.sessionId) ?? 0;
      seen.set(target.sessionId, nth + 1);
      infos.set(call.id, {
        targetSessionId: target.sessionId,
        targetName: target.agentName,
        text: sentTo.get(target.sessionId)?.[nth] ?? null,
      });
    }
  }
  return infos;
};

/** "card #2239" out of a session's title, when it names one. */
export const cardOfTitle = (title: string | null): string | null => {
  const match = title === null ? null : /\bcard #(\d+)/i.exec(title);
  return match?.[1] === undefined ? null : `card #${match[1]}`;
};
