import * as v from 'valibot';
import type { SessionEvent } from './SessionEvent';

const SessionIdSchema = v.pipe(v.string(), v.uuid());
const IdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

/*
 * What a client sends on the session socket (/api/v1/ws), one JSON object per frame, tagged by
 * `type`:
 *
 * send       a message to an agent. With no sessionId it starts a new session of agentId in
 *            projectId (both required then); with a sessionId it continues that session, in the
 *            agent and project the session was started with (agentId and projectId are ignored).
 *            The connection follows the session from then on. skipRelevance true sends the
 *            message without asking the relevance picker for rules (sessions/relevance.ts), for a
 *            continuation of the same task; absent or false, the picker runs.
 * cancel     stops the session's running turn; nothing happens when none is running
 * subscribe  follows a session's live events from now on, e.g. after a reconnect. Events sent
 *            while the client was away are not replayed: the client reloads them over REST.
 * ping       answered with pong, for a client that wants to check the connection is alive
 */
export const ClientMessageSchema = v.variant('type', [
  v.object({
    type: v.literal('send'),
    sessionId: v.optional(SessionIdSchema),
    agentId: v.optional(IdSchema),
    projectId: v.optional(IdSchema),
    text: v.pipe(
      v.string(),
      v.trim(),
      v.nonEmpty('A message cannot be empty'),
      v.maxLength(100_000),
    ),
    skipRelevance: v.optional(v.boolean()),
  }),
  v.object({ type: v.literal('cancel'), sessionId: SessionIdSchema }),
  v.object({ type: v.literal('subscribe'), sessionId: SessionIdSchema }),
  v.object({ type: v.literal('ping') }),
]);

export type ClientMessage = v.InferOutput<typeof ClientMessageSchema>;

/*
 * What the server sends: the session events of every session the connection follows (each carries
 * its sessionId), plus
 *
 * subscribed  the connection now follows that session (after a subscribe)
 * pong        the answer to ping
 * error       a client message was refused; `message` is safe to show a user. A turn's own
 *             failure is a session event of type error instead, which carries the sessionId.
 */
export type ServerMessage =
  | SessionEvent
  | { type: 'subscribed'; sessionId: string }
  | { type: 'pong' }
  | { type: 'error'; message: string };
