import { execute } from './claude/execute';

Bun.serve({
  fetch(req, server) {
    // upgrade the request to a WebSocket
    if (server.upgrade(req)) {
      return; // do not return a Response
    }
    return new Response('Upgrade failed', { status: 500 });
  },
  websocket: {
    message(ws, message) {}, // a message is received
    open(ws) {}, // a socket is opened
    close(ws, code, message) {}, // a socket is closed
    drain(ws) {}, // the socket is ready to receive more data
    ping(ws, data) {}, // a ping is received
    pong(ws, data) {}, // a pong is received
    error(error, ws) {}, // one of the handlers above threw
  }, // handlers
});

execute({ sessionName: ' hub01a17abb-1ffe-7658-a258-dbed36352fb8' }).then((r) => console.log(JSON.stringify(r)));
