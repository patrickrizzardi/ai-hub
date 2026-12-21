import { createAccessVerifier } from './access';
import { configFromEnvironment } from './config';
import { createShareHandler } from './serve';

const config = configFromEnvironment(Bun.env);

if (config.access === null) {
  console.warn(
    'ACCESS_TEAM_DOMAIN or ACCESS_AUDIENCE is not set: email shares answer 503 and only public shares are served',
  );
}

const handler = createShareHandler({
  dataDirectory: config.dataDirectory,
  verifier: config.access === null ? null : createAccessVerifier(config.access),
});

Bun.serve({
  port: config.port,
  hostname: '0.0.0.0',
  fetch: async (request) => {
    try {
      return await handler(request);
    } catch (error) {
      console.error('Serving a share failed', error);
      return new Response('Server error', { status: 500 });
    }
  },
});

console.log(`hub-share listening on ${config.port}`);
