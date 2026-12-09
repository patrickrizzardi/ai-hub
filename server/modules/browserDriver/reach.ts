import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { REACH_SOCKET_NAME } from '../sandbox/bwrap';
import { runScratchOf } from '../claude/runScratch';
import { REACH_ANSWER_TIMEOUT_MS } from './limits';

export type DialApp = (port: number) => Promise<Socket>;

const NO_RUN = 'This session has no live sandbox run, so there is no app of its own to reach';

export const dialReach = async (socketPath: string, port: number): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath });
    let answered = '';
    const fail = (reason: string): void => {
      socket.destroy();
      reject(new Error(reason));
    };
    const timer = setTimeout(() => {
      fail('The sandbox did not answer the connection request in time');
    }, REACH_ANSWER_TIMEOUT_MS);
    const onData = (chunk: Buffer): void => {
      answered += chunk.toString('latin1');
      const end = answered.indexOf('\n');
      if (end < 0) {
        if (answered.length > 16) fail('The sandbox answered with something that is not an answer');
        return;
      }
      clearTimeout(timer);
      socket.off('data', onData);
      socket.pause();
      if (answered.slice(0, end) !== 'ok') {
        fail(`Nothing listens on port ${port} inside the sandbox`);
        return;
      }
      const rest = Buffer.from(answered.slice(end + 1), 'latin1');
      if (rest.length > 0) socket.unshift(rest);
      resolve(socket);
    };
    socket.once('connect', () => {
      socket.write(`${port}\n`);
    });
    socket.on('data', onData);
    socket.once('error', (error) => {
      clearTimeout(timer);
      fail(`The sandbox's connection socket could not be reached: ${error.message}`);
    });
    socket.once('close', () => {
      clearTimeout(timer);
    });
  });

export const reachOfSession =
  (sessionId: string): DialApp =>
  async (port) => {
    const scratch = runScratchOf(sessionId);
    if (scratch === undefined) throw new Error(NO_RUN);
    return dialReach(join(scratch.tmp, REACH_SOCKET_NAME), port);
  };

let reachFor: (sessionId: string) => DialApp = reachOfSession;

export const dialOfSession = (sessionId: string): DialApp => reachFor(sessionId);

export const useReachForTests = (next: (sessionId: string) => DialApp): void => {
  reachFor = next;
};
