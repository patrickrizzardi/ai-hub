import type { YinzerFlow } from 'yinzerflow';
import type { ClientMessage, ServerMessage } from '../../../shared/validation/Socket';
import { setLivePublisher } from '../../modules/liveWork/publish';
import { assertOwnProject, unwatchProject, watchProject } from '../../modules/liveWork/liveWork';
import { isOpen } from './register';
import type { WsSocket } from './register';

/*
 * A project's live work feed on the session socket (shared/validation/LiveWork.ts has the
 * messages). A connection follows a project by joining its channel, `live:<projectId>`, only after
 * the project is known to be the connection's user's (watchProject checks it), and from then on
 * receives the presence, worktreeLive and collisions messages the live work module publishes for
 * it. The module reads and polls a project only while it has a watcher, so a connection that leaves
 * (liveUnwatch or close) takes its share of that cost with it. Joining twice is one watch.
 */

const channel = (projectId: number): string => `live:${projectId}`;

// The projects each connection watches, for its close.
const watched = new WeakMap<WsSocket, Set<number>>();

// Sends the module's messages to the project's channel; set once when the app is built.
export const publishLiveOn = (app: YinzerFlow): void => {
  setLivePublisher((projectId, message) => {
    app.publish(channel(projectId), JSON.stringify(message));
  });
};

const leave = (ws: WsSocket, projectId: number): void => {
  const own = watched.get(ws);
  if (own?.delete(projectId) !== true) return;
  if (isOpen(ws)) ws.unsubscribe(channel(projectId));
  unwatchProject(projectId);
};

// A connection closed: every project it watched loses its watcher.
export const unwatchAllLive = (ws: WsSocket): void => {
  for (const projectId of [...(watched.get(ws) ?? [])]) leave(ws, projectId);
};

// Throws LibraryError notFound for a project that is not the user's, which the caller answers as an
// `error` like any refused message.
export const handleLiveMessage = async (
  ws: WsSocket,
  message: Extract<ClientMessage, { type: 'liveWatch' | 'liveUnwatch' }>,
): Promise<void> => {
  const { projectId } = message;
  if (message.type === 'liveUnwatch') {
    leave(ws, projectId);
    return;
  }
  if (watched.get(ws)?.has(projectId) === true) return;
  await assertOwnProject(ws.data.userId, projectId);
  // from here to the join there is no await: a close cannot fall between the count and the record
  if (!isOpen(ws) || watched.get(ws)?.has(projectId) === true) return;
  const own = watched.get(ws) ?? new Set<number>();
  watched.set(ws, own);
  own.add(projectId);
  watchProject(ws.data.userId, projectId);
  ws.subscribe(channel(projectId));
  const reply: ServerMessage = { type: 'liveWatching', projectId };
  ws.send(JSON.stringify(reply));
};
