import * as v from 'valibot';
import type { RowUpdatedMessage } from './RowUpdated';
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
 *            continuation of the same task; absent or false, the picker runs. interrupt true, for
            a session whose turn is running, stops that turn's current step and delivers the
            message at once in a new turn, with the hub's note that the step was interrupted and
            any messages the stopped turn had not delivered yet (sessions/dispatch.ts); absent or
            false, the message waits for the running turn's next tool boundary. With no turn
            running it is an ordinary send.
 * cancel     stops the session's running turn; nothing happens when none is running
 * subscribe  follows a session's live events from now on, e.g. after a reconnect. Events sent
 *            while the client was away are not replayed: the client reloads the conversation over
 *            REST (GET /api/v1/sessions/:id/messages, see Transcript.ts), which carries the words
 *            only, not the live events.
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
    interrupt: v.optional(v.boolean()),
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
 * rowUpdated  a library row (agent, rule, runbook, role), a project or a session changed on the
 *             server after the response that saved it, carrying the fresh row (RowUpdated.ts; a
 *             session's is its view, state included). Sent to every connection of the row's
 *             owner, whatever session it follows.
 */
export type ServerMessage =
  | SessionEvent
  | RowUpdatedMessage
  | { type: 'subscribed'; sessionId: string }
  | { type: 'pong' }
  | { type: 'error'; message: string };
