import type { ControlsScope } from '../../../shared/validation/AgentControls';
import type { ClientMessage, ServerMessage } from '../../../shared/validation/Socket';
import { controlsPreview } from '../../modules/sessions/controlsPreview';
import { ownedSession } from '../../modules/sessions/sessions';
import { onToolCallsChange } from '../../modules/sessions/toolCalls';
import { onCountsChange, onTurnEnd } from '../../modules/sessions/turns';
import { log } from '../log';
import { isOpen } from './register';
import type { WsSocket } from './register';

/*
 * The live Stop and Kill dialogs (shared/validation/Socket.ts controlsWatch, controlsUnwatch;
 * shared/validation/AgentControls.ts ControlsPreview). A connection has one watch per scopeKey the client
 * names, and one more for a client that names none (the original single watch): each is a target set,
 * checked to be the user's when it is made. The connection is answered with a controlsPreview at
 * once, and with a fresh one whenever something in the hub that the preview shows changes: a run
 * starts or ends, a tool call opens or closes, a hold is placed or released, a message is held or
 * dropped. Those signals come per user or per session, so a change is pushed to the user's watching
 * connections, coalesced per connection into one push a moment later; a burst of changes is one
 * preview. Nothing is read while no connection watches. A watch ends with its connection.
 */

const PUSH_DELAY_MS = 200;

interface Watch {
  scope: ControlsScope;
  userId: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const UNNAMED = Symbol('unnamed');
type WatchKey = string | typeof UNNAMED;

const watches = new WeakMap<WsSocket, Map<WatchKey, Watch>>();

const watchesOf = (ws: WsSocket): Map<WatchKey, Watch> => {
  const own = watches.get(ws) ?? new Map<WatchKey, Watch>();
  watches.set(ws, own);
  return own;
};

// The connections with a watch, for the change signals to look through; a closed one is dropped.
const watching = new Set<WsSocket>();

const send = async (ws: WsSocket, watch: Watch): Promise<void> => {
  const preview = await controlsPreview(watch.userId, watch.scope);
  // the watch may have been replaced or ended, or the connection closed, while the preview was read
  if (!isOpen(ws) || ![...watchesOf(ws).values()].includes(watch)) return;
  const message: ServerMessage = { type: 'controlsPreview', preview };
  ws.send(JSON.stringify(message));
};

const schedule = (ws: WsSocket, watch: Watch): void => {
  if (watch.timer !== null) return;
  watch.timer = setTimeout(() => {
    watch.timer = null;
    send(ws, watch).catch((error: unknown) => {
      log.error('pushing a controls preview failed', error);
    });
  }, PUSH_DELAY_MS);
  watch.timer.unref();
};

const scheduleUser = (userId: number): void => {
  for (const ws of watching) {
    for (const watch of watchesOf(ws).values()) {
      if (watch.userId === userId) schedule(ws, watch);
    }
  }
};

onCountsChange(scheduleUser);
onTurnEnd(({ userId }) => {
  scheduleUser(userId);
});
// a tool call's signal names the session only; any watch may show it, so every watch re-reads
onToolCallsChange(() => {
  for (const ws of watching) {
    for (const watch of watchesOf(ws).values()) schedule(ws, watch);
  }
});

const keyOf = (scopeKey: string | undefined): WatchKey => scopeKey ?? UNNAMED;

const dropWatch = (ws: WsSocket, key: WatchKey): void => {
  const own = watches.get(ws);
  const watch = own?.get(key);
  if (watch?.timer) clearTimeout(watch.timer);
  own?.delete(key);
  if (own?.size === 0) {
    watches.delete(ws);
    watching.delete(ws);
  }
};

export const unwatchControls = (ws: WsSocket): void => {
  for (const key of [...(watches.get(ws)?.keys() ?? [])]) dropWatch(ws, key);
};

/*
 * Starts the connection's watch of `scope` under `scopeKey` (no key is the original single watch),
 * replacing the earlier watch of that key, and answers with the first preview. Throws LibraryError
 * notFound when the scope's session is not the user's (the caller answers it like any refused
 * message), leaving the earlier watch as it was.
 */
export const watchControls = async (
  ws: WsSocket,
  scope: ControlsScope,
  scopeKey?: string,
): Promise<void> => {
  const { userId } = ws.data;
  if (scope.kind === 'agent') await ownedSession(userId, scope.sessionId);
  const key = keyOf(scopeKey);
  dropWatch(ws, key);
  const watch: Watch = { scope, userId, timer: null };
  watchesOf(ws).set(key, watch);
  if (isOpen(ws)) watching.add(ws);
  await send(ws, watch);
};

// The two client messages of the live dialog (shared/validation/Socket.ts).
export const handleControlsMessage = async (
  ws: WsSocket,
  message: Extract<ClientMessage, { type: 'controlsWatch' | 'controlsUnwatch' }>,
): Promise<void> => {
  if (message.type === 'controlsWatch') await watchControls(ws, message.scope, message.scopeKey);
  else dropWatch(ws, keyOf(message.scopeKey));
};
