import { join } from 'path';
import { startTurn } from './modules/claude/execute';

Bun.serve({
  fetch(req, server) {
    // upgrade the request to a WebSocket
    if (server.upgrade(req)) {
      return; // do not return a Response
    }
    return new Response('Upgrade failed', { status: 500 });
  },
  //   websocket: {
  //     message(ws, message) {}, // a message is received
  //     open(ws) {}, // a socket is opened
  //     close(ws, code, message) {}, // a socket is closed
  //     drain(ws) {}, // the socket is ready to receive more data
  //     ping(ws, data) {}, // a ping is received
  //     pong(ws, data) {}, // a pong is received
  //     error(error, ws) {}, // one of the handlers above threw
  //   }, // handlers
});

await startTurn(
  'comment out the websocket section in main.ts',
  // accountId must be an existing accounts row; a fresh uuid starts a new session
  { accountId: 1, id: crypto.randomUUID() },
  {
    model: 'sonnet',
    effort: 'high',
    cwd: join(import.meta.dir, '..'),
    systemPrompt: '',
    tools: ['Bash', 'Read', 'Write', 'Glob'],
  },
  // no websocket listener yet, so events are logged
  { emit: (event) => console.log(event) },
).done.then((r) => console.log(r));
