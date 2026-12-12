import type { ReactElement } from 'react';
import { useMemo } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Breadcrumb } from '@/components/ui/Breadcrumb';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { useNow } from '@/lib/clock';
import { formatUsdMicros } from '@/lib/duration';

import { useSessionTree, useTranscript } from '../api/queries';
import { useSuggestionTexts } from '../api/suggestionTexts';
import type { ObserverView, SessionTreeEntry, SessionView } from '../api/types';
import type { QueuedItem } from '../logic/live';
import { awaitsSettle } from '../logic/live';
import type { LiveStore } from '../logic/liveStore';
import { useLiveSession } from '../logic/liveStore';
import { clockOf, contextLabel, contextOf } from '../logic/present';
import { cardOfTitle, suggestionsOfCalls } from '../logic/suggestions';
import { toolCalls } from '../logic/tools';
import { ObserverSuggestionsContext } from './SuggestionBlock';
import type { ObserverSuggestions } from './SuggestionBlock';
import { PaneFoot } from './PaneFoot';
import { SessionStream } from './SessionStream';

/** The suggest calls of an observer's stream, each with the words it sent. */
const useObserverSuggestionsOf = (
  session: SessionView,
  observer: ObserverView,
  tree: ReadonlyArray<SessionTreeEntry>,
  store: LiveStore,
): ObserverSuggestions => {
  const live = useLiveSession(store, session.id);
  const transcript = useTranscript(session.id, awaitsSettle(live));
  const calls = useMemo(
    () => toolCalls(transcript.data?.messages ?? [], live),
    [transcript.data, live],
  );
  const reached = useMemo(
    () => [
      ...new Set(
        [...suggestionsOfCalls(calls, new Map()).values()].map((info) => info.targetSessionId),
      ),
    ],
    [calls],
  );
  const sentTo = useSuggestionTexts(session.id, reached, observer.suggestions);
  return useMemo(() => {
    const infos = suggestionsOfCalls(calls, sentTo);
    return {
      infoOf: (callId) => infos.get(callId),
      cardOf: (sessionId) =>
        cardOfTitle(tree.find((entry) => entry.id === sessionId)?.title ?? null),
    };
  }, [calls, sentTo, tree]);
};

interface ObserverPaneProps {
  readonly observer: ObserverView;
  readonly root: SessionView;
  readonly tree: ReadonlyArray<SessionTreeEntry>;
  readonly store: LiveStore;
  readonly agentName: (session: SessionView) => string;
  readonly onSelectAgent: (id: string) => void;
  readonly onOpenFull: (sessionId: string) => void;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly onSend: (sessionId: string) => void;
  readonly onForceSend: (sessionId: string, item: QueuedItem) => void;
}

const ObserverSession = ({
  session,
  observer,
  root,
  tree,
  store,
  agentName,
  onSelectAgent,
  onOpenFull,
  draft,
  onDraftChange,
  onSend,
  onForceSend,
}: ObserverPaneProps & { readonly session: SessionTreeEntry }): ReactElement => {
  const now = useNow();
  const live = useLiveSession(store, session.id);
  const context = contextOf(session, live);
  const suggestions = useObserverSuggestionsOf(session, observer, tree, store);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-4 pt-3 pb-1.5">
        <Breadcrumb
          items={[
            { label: agentName(root), onSelect: () => onSelectAgent(root.id) },
            {
              label: observer.agentName,
              badge: (
                <Badge tone="observer" size="sm">
                  observer
                </Badge>
              ),
            },
          ]}
          action={
            <Button variant="ghost" size="sm" onClick={() => onOpenFull(session.id)}>
              Open full ›
            </Button>
          }
        />
      </div>
      <div className="flex flex-none flex-wrap gap-x-4 gap-y-1 border-b border-line px-4 pb-3 font-mono text-small text-dim">
        <span className={session.state === 'idle' ? '' : 'text-acc-2'}>
          {session.state === 'idle' ? '' : 'looking · '}
          {clockOf(session, now)}
        </span>
        {context === null ? null : (
          <span>
            context <b className="font-medium text-fg">{contextLabel(context)}</b>
          </span>
        )}
        <span>
          cost <b className="font-medium text-fg">{formatUsdMicros(session.ownCostMicros)}</b>
        </span>
        <span>
          runs <b className="font-medium text-fg">{session.runCount}</b>
        </span>
        <span>
          suggestions <b className="font-medium text-fg">{observer.suggestions}</b>
        </span>
      </div>
      {observer.earlierSuggestions === 0 ? null : (
        <p className="m-0 flex-none border-b border-line px-4 py-2 text-ui text-dim">
          ↰ Continues from its earlier session ({observer.earlierSuggestions}{' '}
          {observer.earlierSuggestions === 1 ? 'suggestion' : 'suggestions'})
        </p>
      )}
      <ObserverSuggestionsContext value={suggestions}>
        <SessionStream
          key={session.id}
          session={session}
          tree={[]}
          store={store}
          agentName={() => observer.agentName}
          compact
          selectedAgentId={session.id}
          onSelectAgent={onSelectAgent}
          onForceSend={(item) => onForceSend(session.id, item)}
        />
      </ObserverSuggestionsContext>
      <PaneFoot
        session={session}
        agent={observer.agentName}
        isRoot={false}
        active={session.state !== 'idle' || live.open}
        draft={draft}
        onDraftChange={onDraftChange}
        onSend={() => onSend(session.id)}
      />
    </div>
  );
};

/**
 * The lower half of the Agents pane for a selected observer: its session as any agent's, with the
 * "observer" badge, the suggestions it made as teal blocks in its stream, and its own message box
 * with Pause and Stop. The observer is no row of the tree, so its session is read by its own id.
 */
export const ObserverPane = (props: ObserverPaneProps): ReactElement => {
  const tree = useSessionTree(props.observer.sessionId);
  const [session] = tree.data ?? [];
  if (session === undefined) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center">
        <Spinner label="Loading the observer" />
      </div>
    );
  }
  return <ObserverSession {...props} session={session} />;
};
