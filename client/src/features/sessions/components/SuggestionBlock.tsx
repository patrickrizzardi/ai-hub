import type { ReactElement } from 'react';
import { createContext, useContext } from 'react';

import type { SuggestionInfo } from '../logic/suggestions';

/** What an observer's stream knows about each of its suggest calls, by call id. */
export interface ObserverSuggestions {
  readonly infoOf: (callId: string) => SuggestionInfo | undefined;
  /** "card #2239" for the session a suggestion reached, when its title names one. */
  readonly cardOf: (sessionId: string) => string | null;
}

export const ObserverSuggestionsContext = createContext<ObserverSuggestions | null>(null);

/** The context's value for a suggest call, or null in a stream that is not an observer's. */
export const useObserverSuggestions = (): ObserverSuggestions | null =>
  useContext(ObserverSuggestionsContext);

/**
 * One suggestion an observer made, as a teal-edged block: who it went to (their name selects that
 * agent), the card they were on, and the observer's words. A suggestion whose words have not
 * loaded shows its header alone.
 */
export const SuggestionBlock = ({
  info,
  card,
  onSelectAgent,
}: {
  readonly info: SuggestionInfo;
  readonly card: string | null;
  readonly onSelectAgent: (sessionId: string) => void;
}): ReactElement => (
  <div className="rounded-control border border-lane-teal/45 bg-lane-teal/6 px-2.5 py-2">
    <div className="mb-1 text-small text-lane-teal">
      Suggested to{' '}
      <button
        type="button"
        onClick={() => onSelectAgent(info.targetSessionId)}
        className="border-0 bg-transparent p-0 text-lane-teal underline decoration-lane-teal/45 underline-offset-[3px]"
      >
        {info.targetName}
      </button>
      {card === null ? null : ` · ${card}`}
    </div>
    {info.text === null ? null : (
      <p className="m-0 text-ui whitespace-pre-wrap text-fg">{info.text}</p>
    )}
  </div>
);
