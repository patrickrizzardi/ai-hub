import * as v from 'valibot';
import type { YinzerFlow } from 'yinzerflow';
import { ClientMessageSchema } from '../../../shared/validation/Socket';
import type { ClientMessage, ServerMessage } from '../../../shared/validation/Socket';
import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { TurnError } from '../../modules/claude/execute';
import { LibraryError } from '../../modules/library/errors';
import { cancelTurn, dispatch } from '../../modules/sessions/dispatch';
import type { Sent } from '../../modules/sessions/dispatch';
import { ownedSession } from '../../modules/sessions/sessions';
import { log } from '../log';
import { isOpen, registerWsRoute } from './register';
import type { WsSocket } from './register';

/*
 * /api/v1/ws: the live side of sessions (shared/validation/Socket.ts has the messages both ways).
 * A connection follows a session by joining its channel, `session:<id>`, and only after the
 * session is known to be the connection's user's: on a send (dispatch checks it before calling
 * attach) or on a subscribe. A turn's events are published to that channel, not to a connection,
 * so a turn keeps running and storing when its client goes away, and a client that comes back and
 * subscribes gets the events from then on; what it missed it reloads over REST. The one answer to a
 * send, `sent`, is a reply to the sending connection and is not published to the channel. Apart from
 * sessions, every connection follows its user's own channel from the moment it opens, for the
 * "row updated" messages (library/rowUpdated.ts).
 */

export const SESSION_SOCKET_PATH = '/api/v1/ws';

const channel = (sessionId: string): string => `session:${sessionId}`;

// Every connection of a user joins this channel when it opens: it carries what the server changes
// after a response (rowUpdated), whatever session the connection follows. The user id is the
// upgrade's own (register.ts), so a connection can only ever join its own user's channel.
export const userChannel = (userId: number): string => `user:${userId}`;

// a reply to a connection that has closed is dropped by the library
const reply = (ws: WsSocket, message: ServerMessage): void => {
  ws.send(JSON.stringify(message));
};

// Only messages written to be shown reach the client; anything else is logged and answered with a
// fixed text, so SQL, paths and stack traces never leave the server.
const publicMessage = (error: unknown): string => {
  if (error instanceof v.ValiError || error instanceof SyntaxError) return 'Invalid message';
  if (error instanceof LibraryError || error instanceof TurnError) return error.message;
  log.error('websocket message failed', error);
  return 'Something went wrong';
};

const parse = (data: Buffer | string): ClientMessage =>
  v.parse(ClientMessageSchema, JSON.parse(String(data)));

const follow = (
  app: YinzerFlow,
  ws: WsSocket,
  sessionId: string,
): ((event: SessionEvent) => void) => {
  // a connection that closed while the checks ran would stay in the channel for good (register.ts)
  if (isOpen(ws)) ws.subscribe(channel(sessionId));
  return (event: SessionEvent): void => {
    app.publish(channel(sessionId), JSON.stringify(event));
  };
};

const handle = async (app: YinzerFlow, ws: WsSocket, message: ClientMessage): Promise<void> => {
  const { userId } = ws.data;
  switch (message.type) {
    case 'subscribe': {
      const session = await ownedSession(userId, message.sessionId);
      follow(app, ws, session.id);
      reply(ws, { type: 'subscribed', sessionId: session.id });
      return;
    }
    case 'cancel':
      await cancelTurn(userId, message.sessionId);
      return;
    case 'send': {
      const attach = (sessionId: string): ((event: SessionEvent) => void) =>
        follow(app, ws, sessionId);
      // the schema lets text be missing only on an interrupt, which has no message of its own
      const { text = '', skipRelevance = false, interrupt = false } = message;
      // the sender alone is told the message was accepted: the session's events go to the channel
      const onSent: Sent = ({ sessionId, id }) => {
        reply(ws, { type: 'sent', sessionId, id });
      };
      if (message.sessionId !== undefined) {
        await dispatch({
          userId,
          sessionId: message.sessionId,
          text,
          skipRelevance,
          interrupt,
          onSent,
          attach,
        });
      } else if (text === '') {
        reply(ws, { type: 'error', message: 'A new session needs a message' });
      } else if (message.agentId !== undefined && message.projectId !== undefined) {
        await dispatch({
          userId,
          agentId: message.agentId,
          projectId: message.projectId,
          text,
          skipRelevance,
          interrupt,
          onSent,
          attach,
        });
      } else {
        reply(ws, { type: 'error', message: 'A new session needs an agentId and a projectId' });
      }
      return;
    }
    case 'ping':
      reply(ws, { type: 'pong' });
      return;
    default: {
      // unreachable while every message type has a case: the schema admits no other
      const unhandled: never = message;
      throw new TypeError(`Unhandled message ${JSON.stringify(unhandled)}`);
    }
  }
};

export const registerSessionSocket = (app: YinzerFlow, allowedOrigins: Array<string>): void => {
  registerWsRoute(app, {
    path: SESSION_SOCKET_PATH,
    allowedOrigins,
    handlers: {
      open: (ws) => {
        // a connection that closed during the upgrade would stay in the channel for good
        if (isOpen(ws)) ws.subscribe(userChannel(ws.data.userId));
      },
      message: async (ws, data) => {
        try {
          await handle(app, ws, parse(data));
        } catch (error) {
          reply(ws, { type: 'error', message: publicMessage(error) });
        }
      },
    },
  });
};
