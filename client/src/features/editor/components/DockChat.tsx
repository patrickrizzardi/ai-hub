import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';

import { useAgents } from '../../library/api/queries';
import { Conversation } from '../../sessions/components/Conversation';
import type { LiveStore } from '../../sessions/logic/liveStore';
import { useNames } from '../../sessions/useNames';
import { useOpenSession } from '../../sessions/useOpenSession';
import { useSessionActions } from '../../sessions/useSessionActions';

const ignore = (): void => undefined;

/**
 * One session's chat in the dock: the Sessions page's own conversation (transcript, dispatch cards,
 * questions, message box) without its header, which the dock's tabs replace. It follows the
 * session's tree over a socket of its own, so the dock stays live whatever the editor's feed does.
 */
export const DockChat = ({
  sessionId,
  store,
  onSelectAgent,
}: {
  readonly sessionId: string;
  readonly store: LiveStore;
  /** An agent picked in the conversation: the dock shows its chat when it has a tab. */
  readonly onSelectAgent: (sessionId: string) => void;
}): ReactElement => {
  const { session, entries, failure, follow } = useOpenSession(sessionId);
  const actions = useSessionActions({ store, follow, entries, draftId: null });
  const agents = useAgents();
  const names = useNames(session === undefined ? [] : [session]);
  if (session === undefined) {
    return failure === null ? (
      <Spinner className="m-auto" label="Loading the chat" />
    ) : (
      <p
        role="alert"
        className="m-auto max-w-[36ch] px-4 text-center text-ui leading-normal text-dim"
      >
        This chat could not be opened: {failure}
      </p>
    );
  }
  return (
    <Conversation
      bare
      session={session}
      tree={entries ?? []}
      store={store}
      actions={actions}
      agent={agents.data?.find((candidate) => candidate.id === session.agentId)}
      agentName={names.agentName}
      projectName={names.projectName(session)}
      handedToName={names.handedToName(session) ?? 'an agent'}
      selectedAgentId={sessionId}
      onSelectAgent={onSelectAgent}
      handedOffFrom={null}
      onDismissHandedOff={ignore}
    />
  );
};
