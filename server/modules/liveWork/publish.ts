import type { ServerMessage } from '../../../shared/validation/Socket';

/*
 * How the live work module tells the connections watching a project something changed
 * (LiveWork.ts). The module calls publishLive and knows nothing of sockets; the transport sets the
 * publisher once when the app is built (transport/app.ts), which sends the message on the project's
 * channel (transport/ws/liveWatch.ts). Until one is set, which is every unit that runs without the
 * app, a publish is dropped. A publish never throws: it follows work that has already happened, and
 * a client that missed one reloads over GET (.claude/rules/transport-and-state.md).
 */

export type LivePublisher = (projectId: number, message: ServerMessage) => void;

let publisher: LivePublisher = () => undefined;

export const setLivePublisher = (next: LivePublisher): void => {
  publisher = next;
};

export const publishLive = (projectId: number, message: ServerMessage): void => {
  try {
    publisher(projectId, message);
  } catch (error) {
    console.error(`Publishing a ${message.type} message for project ${projectId} failed`, error);
  }
};
