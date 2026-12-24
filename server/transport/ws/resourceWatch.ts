import type { YinzerFlow } from 'yinzerflow';
import type { ClientMessage, ServerMessage } from '../../../shared/validation/Socket';
import {
  setResourcePublisher,
  unwatchResource,
  watchResource,
} from '../../modules/resourceUsage/resourcePush';
import { isOpen } from './register';
import type { WsSocket } from './register';

const channel = (userId: number): string => `resource:${userId}`;

const watching = new WeakSet<WsSocket>();

export const publishResourceOn = (app: YinzerFlow): void => {
  setResourcePublisher((userId, message) => {
    app.publish(channel(userId), JSON.stringify(message));
  });
};

const leave = (ws: WsSocket): void => {
  if (!watching.delete(ws)) return;
  if (isOpen(ws)) ws.unsubscribe(channel(ws.data.userId));
  unwatchResource(ws.data.userId);
};

export const unwatchResourceOf = (ws: WsSocket): void => {
  leave(ws);
};

export const handleResourceMessage = (
  ws: WsSocket,
  message: Extract<ClientMessage, { type: 'resourceWatch' | 'resourceUnwatch' }>,
): void => {
  if (message.type === 'resourceUnwatch') {
    leave(ws);
    return;
  }
  if (!isOpen(ws) || watching.has(ws)) return;
  watching.add(ws);
  watchResource(ws.data.userId);
  ws.subscribe(channel(ws.data.userId));
  const reply: ServerMessage = { type: 'resourceWatching' };
  ws.send(JSON.stringify(reply));
};
