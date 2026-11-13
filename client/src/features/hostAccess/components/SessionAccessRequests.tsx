import type { ReactElement } from 'react';

import { useSessionAccessRequests } from '../api/requests';
import { AccessRequestCard } from './AccessRequestCard';

/**
 * The SSH access requests of one session, above its composer: open while one waits for Chief in
 * the chat, folded once decided. Read from the session's own list (GET
 * /sessions/:id/ssh-access-requests), not from the transcript, and kept live by the request pushes.
 * A session with none draws nothing; a failed read draws nothing either (the Inbox still has them).
 */
export const SessionAccessRequests = ({
  sessionId,
}: {
  readonly sessionId: string;
}): ReactElement | null => {
  const requests = useSessionAccessRequests(sessionId);
  const list = requests.data ?? [];
  if (list.length === 0) {
    return null;
  }
  return (
    <section
      aria-label="SSH access requests"
      className="mx-auto grid max-h-[45%] w-full max-w-[760px] flex-none gap-2.5 overflow-auto px-4 py-2"
    >
      {list.map((request) => (
        <AccessRequestCard key={request.id} request={request} />
      ))}
    </section>
  );
};
