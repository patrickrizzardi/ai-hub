import * as v from 'valibot';
import type { YinzerFlow } from 'yinzerflow';
import { ClientIdSchema, ClientMessageSchema } from '../../../shared/validation/Socket';
import type { ClientMessage, ServerMessage } from '../../../shared/validation/Socket';
import type { SessionEvent } from '../../../shared/validation/SessionEvent';
import { ArtifactError } from '../../modules/artifacts/errors';
import { withArtifactMarks } from '../../modules/artifacts/send';
import { TurnError } from '../../modules/claude/runError';
import { ImageError } from '../../modules/images/errors';
import { freedAttachmentsOf } from '../../modules/images/send';
import { LibraryError } from '../../modules/library/errors';
import { routeArtifactSend } from '../../modules/sessions/artifactChat';
import { cancelTurn } from '../../modules/sessions/cancelTurn';
import { answerOpenQuestionInChat } from '../../modules/sessions/chatAnswer';
import { dispatch } from '../../modules/sessions/dispatch';
import { releaseQuestions } from '../../modules/sessions/questionHold';
import { runningTurn } from '../../modules/sessions/turns';
import type { Sent } from '../../modules/sessions/dispatch';
import { pauseSession, resumeSession } from '../../modules/sessions/pause';
import { handleControlsMessage, unwatchControls } from './controlsWatch';
import { handleLiveMessage, unwatchAllLive } from './liveWatch';
import { handleResourceMessage, unwatchResourceOf } from './resourceWatch';
import { NO_SUCH_SESSION, ownedSessionIds } from '../../modules/sessions/sessions';
import { WalkthroughError } from '../../modules/sessions/walkthroughs/errors';
import { stuckWording } from '../../modules/sessions/walkthroughs/service';
import type { StuckWording } from '../../modules/sessions/walkthroughs/service';
import { log } from '../log';
import { isOpen, registerWsRoute } from './register';
import type { WsSocket } from './register';

/*
 * /api/v1/ws: the live side of sessions (shared/validation/Socket.ts has the messages both ways).
 * A connection follows a session by joining its channel, `session:<id>`, and only after the
 * session is known to be the connection's user's: on a send (dispatch checks it before calling
 * attach) or on a subscribe. One subscribe names up to SUBSCRIBE_BATCH_MAX sessions and checks them
 * in one query, so a client following a big tree spends a few frames of the connection's message
 * rate limit (options.ts) on it, not one per session. A turn's events are published to that
 * channel, not to a connection, so a turn keeps running and storing when its client goes away, and a client that comes back and
 * subscribes gets the events from then on; what it missed it reloads over REST. A session an agent
 * dispatches is joined, as it is created and before its first event, by every connection of the user
 * that follows the session that dispatched it (followDispatched), so a page following a dispatcher
 * never misses the start of what it dispatched, down to any depth. The one answer to a
 * send, `sent`, is a reply to the sending connection and is not published to the channel. Apart from
 * sessions, every connection follows its user's own channel from the moment it opens, for the
 * "row updated" messages (library/rowUpdated.ts), and the hub's channel, for those of rows that are
 * the whole hub's (the services').
 *
 * Sends are handled one at a time per connection, in the order they arrived (inSendOrder): a send
 * starts only once the connection's previous send has been accepted, that is once its `sent` or
 * `error` reply is out and, when it started or fed a turn, the message has been handed to the turn
 * (dispatch() resolves at exactly that point, never when the turn ends). So the replies to a
 * connection's sends come back in the order it sent them, which is how a client pairs each reply
 * with its oldest unanswered send, whatever each send's relevance pick took. A send that is refused
 * or throws is answered and the next one goes on. An interrupt waits for the turn it stops to end,
 * so the sends behind it on the connection wait for that too; a stop is quick. cancel, pause,
 * resume, subscribe and ping are outside the queue and run at once, so a Stop or a Pause is never
 * stuck behind a send. Connections
 * never wait on each other. A send that fails to parse as a message still counts as a send, so its
 * `error` keeps its place in line.
 */

export const SESSION_SOCKET_PATH = '/api/v1/ws';

const channel = (sessionId: string): string => `session:${sessionId}`;

// Every connection of a user joins this channel when it opens: it carries what the server changes
// after a response (rowUpdated), whatever session the connection follows. The user id is the
// upgrade's own (register.ts), so a connection can only ever join its own user's channel.
export const userChannel = (userId: number): string => `user:${userId}`;

// Every connection joins this channel too when it opens: it carries the rowUpdated messages of
// rows that are the hub's and not one user's (library/rowUpdated.ts publishHubRowUpdated).
export const HUB_CHANNEL = 'hub';

// a reply to a connection that has closed is dropped by the library
const reply = (ws: WsSocket, message: ServerMessage): void => {
  ws.send(JSON.stringify(message));
};

// Only messages written to be shown reach the client; anything else is logged and answered with a
// fixed text, so SQL, paths and stack traces never leave the server.
const publicMessage = (error: unknown): string => {
  if (error instanceof v.ValiError || error instanceof SyntaxError) return 'Invalid message';
  if (
    error instanceof LibraryError ||
    error instanceof TurnError ||
    error instanceof ImageError ||
    (error instanceof ArtifactError && error.kind !== 'failed')
  ) {
    return error.message;
  }
  log.error('websocket message failed', error);
  return 'Something went wrong';
};

const echoOfRawSend = (frame: unknown): { clientId?: string } => {
  if (!isSend(frame)) return {};
  const parsed = v.safeParse(ClientIdSchema, (frame as { clientId?: unknown }).clientId);
  return parsed.success ? { clientId: parsed.output } : {};
};

const fail = (ws: WsSocket, error: unknown, echo: { clientId?: string }): void => {
  const freed = freedAttachmentsOf(error);
  reply(ws, {
    type: 'error',
    message: publicMessage(error),
    ...echo,
    ...(freed === undefined || freed.images.length === 0
      ? {}
      : { freedImageIds: [...freed.images] }),
    ...(freed === undefined || freed.files.length === 0 ? {} : { freedFileIds: [...freed.files] }),
  });
};

// The frame's JSON, or undefined for text that is not JSON, which the schema then refuses as an
// invalid message.
const frameOf = (data: Buffer | string): unknown => {
  try {
    return JSON.parse(String(data));
  } catch {
    return undefined;
  }
};

const isSend = (frame: unknown): boolean =>
  typeof frame === 'object' && frame !== null && 'type' in frame && frame.type === 'send';

// Each connection's last send; the stored promise never rejects, so one failure cannot stop the line.
const sendQueues = new WeakMap<WsSocket, Promise<void>>();

const inSendOrder = async (ws: WsSocket, work: () => Promise<void>): Promise<void> => {
  const run = (sendQueues.get(ws) ?? Promise.resolve()).then(work);
  sendQueues.set(
    ws,
    run.catch(() => undefined),
  );
  return run;
};

// Where the session's events go: its channel, whoever follows it, nobody included. The hub's own
// attach (app.ts) is this alone, for a run it starts with no connection behind it.
export const sessionEmit =
  (app: YinzerFlow, sessionId: string): ((event: SessionEvent) => void) =>
  (event) => {
    app.publish(channel(sessionId), JSON.stringify(event));
  };

// Every open connection, by its user: who followDispatched looks through.
const connections = new Map<number, Set<WsSocket>>();

/*
 * Joins each of the user's open connections that follows the dispatcher's channel to the new
 * session's channel (dispatch.ts setFollowDispatched). Only that user's connections are looked at,
 * and the new session is that user's, as its dispatcher is: a connection never joins another
 * user's session this way.
 */
export const followDispatched = (userId: number, parentId: string, childId: string): void => {
  for (const ws of connections.get(userId) ?? []) {
    if (isOpen(ws) && ws.isSubscribed(channel(parentId))) ws.subscribe(channel(childId));
  }
};

// Called only once the session is known to be the connection's user's.
const join = (ws: WsSocket, sessionId: string): void => {
  // a connection that closed while the checks ran would stay in the channel for good (register.ts)
  if (isOpen(ws)) ws.subscribe(channel(sessionId));
};

const follow = (
  app: YinzerFlow,
  ws: WsSocket,
  sessionId: string,
): ((event: SessionEvent) => void) => {
  join(ws, sessionId);
  return sessionEmit(app, sessionId);
};

type SendMessage = Extract<ClientMessage, { type: 'send' }>;

// The send's text with the unsent marks of the artifact it names appended, taken in one
// transaction (modules/artifacts/send.ts); the text as it is, and a giveBack that does nothing,
// when it names none. Marks go with a message to a session that has started, so a send that names
// an artifact and no session is refused.
const withMarksOf = async (
  userId: number,
  message: SendMessage,
): Promise<{ text: string; giveBack: () => Promise<void> }> => {
  const text = message.text ?? '';
  const { artifactId, sessionId } = message;
  if (artifactId === undefined) {
    return { text, giveBack: async () => Promise.resolve() };
  }
  if (sessionId === undefined) {
    throw new ArtifactError('Marks go with a message to a session that has started', 'invalid');
  }
  return withArtifactMarks(userId, artifactId, sessionId, text);
};

// Joins every one of the user's sessions among `sessionIds` and answers as shared/validation/Socket.ts
// says: the user's ids are joined whatever the others are. A session whose turn is running also
// gets the text so far of each block of that turn (blockSnapshot, SessionEvent.ts), sent to this
// connection alone in the same synchronous run as its join, so no delta falls between the
// snapshots and the channel.
const subscribe = async (ws: WsSocket, sessionIds: ReadonlyArray<string>): Promise<void> => {
  const owned = await ownedSessionIds(ws.data.userId, sessionIds);
  for (const sessionId of owned) {
    join(ws, sessionId);
    for (const snapshot of runningTurn(sessionId)?.blockSnapshots?.() ?? []) {
      ws.send(JSON.stringify(snapshot));
    }
  }
  if (owned.length > 0) reply(ws, { type: 'subscribed', sessionIds: owned });
  if (owned.length < new Set(sessionIds).size) {
    reply(ws, { type: 'error', message: NO_SUCH_SESSION });
  }
};

const routedToArtifactChat = async (
  userId: number,
  message: SendMessage,
  onSent: Sent,
  attach: (sessionId: string) => (event: SessionEvent) => void,
): Promise<SendMessage | null> => {
  const { artifactId, sessionId } = message;
  if (artifactId === undefined || sessionId === undefined) return message;
  const route = await routeArtifactSend({
    userId,
    artifactId,
    sessionId,
    text: message.text ?? '',
    hasUploads: (message.imageIds?.length ?? 0) + (message.fileIds?.length ?? 0) > 0,
    skipRelevance: message.skipRelevance ?? false,
    onSent,
    attach,
  });
  return route.kind === 'started' ? null : { ...message, sessionId: route.sessionId };
};

const NOTHING_NEW_TO_SEND = 'Nothing new to send';

const withStuckNote = async (
  userId: number,
  message: SendMessage,
  words: string,
): Promise<StuckWording | null> => {
  const { walkthroughStuck, sessionId } = message;
  if (walkthroughStuck === undefined) return null;
  if (sessionId === undefined) {
    throw new WalkthroughError(
      'A stuck note goes with a message to a session that has started',
      'invalid',
    );
  }
  return stuckWording(userId, sessionId, walkthroughStuck, words);
};

const logStuckFailure = (error: unknown): void => {
  console.error('Marking a step stuck after its message was sent failed', error);
};

interface ChatAnswer {
  userId: number;
  sessionId: string;
  text: string;
  onSent: Sent;
  attach: (sessionId: string) => (event: SessionEvent) => void;
  refuse: (message: string) => void;
  plainText: boolean;
  giveBack: () => Promise<void>;
  commitStuck: () => Promise<unknown>;
}

const handledAsAnswer = async ({
  userId,
  sessionId,
  text,
  onSent,
  attach,
  refuse,
  plainText,
  giveBack,
  commitStuck,
}: ChatAnswer): Promise<boolean> => {
  releaseQuestions(sessionId);
  if (!plainText || text === '') return false;
  const outcome = await answerOpenQuestionInChat(userId, sessionId, text);
  if (outcome.answered) {
    const id = crypto.randomUUID();
    onSent({ sessionId, id });
    attach(sessionId)({ type: 'messageDelivered', sessionId, id, text, from: { kind: 'user' } });
    await commitStuck();
    return true;
  }
  if (outcome.refusal === null) return false;
  await giveBack();
  refuse(outcome.refusal);
  return true;
};

const dispatchToSession = async (
  input: Parameters<typeof dispatch>[0],
  giveBack: () => Promise<void>,
  commitStuck: () => Promise<unknown>,
): Promise<void> => {
  try {
    await dispatch(input);
  } catch (error) {
    await giveBack();
    throw error;
  }
  await commitStuck();
};

// A send: a message to a session that has started, or the first message of a new one.
const handleSend = async (app: YinzerFlow, ws: WsSocket, sent: SendMessage): Promise<void> => {
  const { userId } = ws.data;
  const echo = sent.clientId === undefined ? {} : { clientId: sent.clientId };
  const refuse = (message: string): void => {
    reply(ws, { type: 'error', message, ...echo });
  };
  const attach = (sessionId: string): ((event: SessionEvent) => void) => follow(app, ws, sessionId);
  // the sender alone is told the message was accepted: the session's events go to the channel
  const onSent: Sent = ({ sessionId, id }) => {
    reply(ws, { type: 'sent', sessionId, id, ...echo });
  };
  const routed = await routedToArtifactChat(userId, sent, onSent, attach);
  if (routed === null) return;
  const message = routed;
  // the schema lets text be missing only on an interrupt, which has no message of its own, and
  // empty on a message of images or files alone
  const { skipRelevance = false, interrupt = false, imageIds = [], fileIds = [] } = message;
  const marked = await withMarksOf(userId, message);
  const stuck = await withStuckNote(userId, message, marked.text);
  const text = stuck?.text ?? marked.text;
  if (text === '' && !interrupt && imageIds.length + fileIds.length === 0) {
    refuse(NOTHING_NEW_TO_SEND);
    return;
  }
  if (message.sessionId !== undefined) {
    const answeredHere = await handledAsAnswer({
      userId,
      sessionId: message.sessionId,
      text,
      onSent,
      attach,
      refuse,
      plainText: !interrupt && imageIds.length + fileIds.length === 0,
      giveBack: marked.giveBack,
      commitStuck: async () => stuck?.commit().catch(logStuckFailure),
    });
    if (answeredHere) return;
    await dispatchToSession(
      {
        userId,
        sessionId: message.sessionId,
        text,
        imageIds,
        fileIds,
        skipRelevance,
        interrupt,
        revive: true,
        onSent,
        attach,
      },
      marked.giveBack,
      async () => stuck?.commit().catch(logStuckFailure),
    );
  } else if (imageIds.length > 0 || fileIds.length > 0) {
    refuse('Images and files go with a message to a session that has started');
  } else if (text === '') {
    refuse('A new session needs a message');
  } else if (message.agentId === undefined) {
    refuse('A new session needs an agentId');
  } else {
    // no projectId starts a session with no project (sessions/dispatch.ts)
    await dispatch({
      userId,
      agentId: message.agentId,
      projectId: message.projectId ?? null,
      text,
      nameWithHaiku: true,
      skipRelevance,
      interrupt,
      onSent,
      attach,
    });
  }
};

const handle = async (app: YinzerFlow, ws: WsSocket, message: ClientMessage): Promise<void> => {
  const { userId } = ws.data;
  switch (message.type) {
    case 'subscribe':
      await subscribe(ws, message.sessionIds);
      return;
    case 'cancel':
      await cancelTurn(userId, message.sessionId);
      return;
    // answered by the session's pushed row, not by a reply (shared/validation/Socket.ts)
    case 'pause':
      await pauseSession(userId, message.sessionId, { by: 'owner' });
      return;
    case 'resume':
      await resumeSession(userId, message.sessionId, 'owner');
      return;
    case 'send':
      await handleSend(app, ws, message);
      return;
    case 'controlsWatch':
    case 'controlsUnwatch':
      await handleControlsMessage(ws, message);
      return;
    case 'liveWatch':
    case 'liveUnwatch':
      await handleLiveMessage(ws, message);
      return;
    case 'resourceWatch':
    case 'resourceUnwatch':
      handleResourceMessage(ws, message);
      return;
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
        if (!isOpen(ws)) return;
        ws.subscribe(userChannel(ws.data.userId));
        ws.subscribe(HUB_CHANNEL);
        const own = connections.get(ws.data.userId) ?? new Set<WsSocket>();
        connections.set(ws.data.userId, own);
        own.add(ws);
      },
      close: (ws) => {
        const own = connections.get(ws.data.userId);
        own?.delete(ws);
        unwatchControls(ws);
        unwatchAllLive(ws);
        unwatchResourceOf(ws);
        if (own?.size === 0) connections.delete(ws.data.userId);
      },
      message: async (ws, data) => {
        const frame = frameOf(data);
        const answer = async (): Promise<void> => {
          try {
            await handle(app, ws, v.parse(ClientMessageSchema, frame));
          } catch (error) {
            fail(ws, error, echoOfRawSend(frame));
          }
        };
        await (isSend(frame) ? inSendOrder(ws, answer) : answer());
      },
    },
  });
};
