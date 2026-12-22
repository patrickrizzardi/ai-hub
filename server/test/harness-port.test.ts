import { describe, expect, test } from 'bun:test';
import { YinzerFlow } from 'yinzerflow';
import { CONSTRUCTION_ONLY_PORT, listenOnFreePort } from './harness';

const SERVERS_AT_ONCE = 12;

describe('the harness port handout', () => {
  // Medium tier. Bug caught: two servers started at once handed the same port (a port probed free,
  // released, then bound later), so one test file's requests reach another file's server or fail
  // with EADDRINUSE. The kernel assigns the port at the server's own bind, so none is released first.
  test('servers started at once each get a port of their own and answer on it', async () => {
    const apps = Array.from({ length: SERVERS_AT_ONCE }, (_, index) => {
      const app = new YinzerFlow({ port: CONSTRUCTION_ONLY_PORT, host: '127.0.0.1' });
      app.get('/who', () => ({ index }));
      return app;
    });
    try {
      const ports = await Promise.all(apps.map(async (app) => listenOnFreePort(app)));
      expect(new Set(ports).size).toBe(SERVERS_AT_ONCE);
      const answers = await Promise.all(
        ports.map(async (port) => (await fetch(`http://127.0.0.1:${port}/who`)).json()),
      );
      expect(answers).toEqual(apps.map((_, index) => ({ index })));
    } finally {
      await Promise.all(apps.map(async (app) => app.close()));
    }
  });
});
