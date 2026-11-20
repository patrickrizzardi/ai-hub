/*
 * Joins every connection of the user that follows a session to a session it just dispatched, set by
 * the transport (transport/ws/sessions.ts) and a no-op until then. Called once the new session's
 * row exists and before its first event: the hub replays nothing, and a page can only subscribe once
 * the session's row has reached it, after its first events may have gone.
 */
type Follow = (userId: number, parentId: string, childId: string) => void;

let follow: Follow = () => undefined;

export const setFollowDispatched = (next: Follow): void => {
  follow = next;
};

export const followDispatched: Follow = (userId, parentId, childId) => {
  follow(userId, parentId, childId);
};
