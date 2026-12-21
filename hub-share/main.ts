import { createAccessVerifier } from './access';
import { configFromEnvironment } from './config';
import { sweepInbox } from './inbox';
import { createShareHandler } from './serve';
import { snapshotFileName } from './snapshot';

const config = configFromEnvironment(Bun.env);

if (config.access === null) {
  console.warn(
    'ACCESS_TEAM_DOMAIN or ACCESS_AUDIENCE is not set: email shares answer 503 and only public shares are served',
  );
}

const handler = createShareHandler({
  dataDirectory: config.dataDirectory,
  inboxDirectory: config.inboxDirectory,
  verifier: config.access === null ? null : createAccessVerifier(config.access),
});

const SWEEP_EVERY_MS = 60 * 60 * 1000;

const sweep = async (): Promise<void> => {
  const snapshotExists = async (linkId: string): Promise<boolean> =>
    Bun.file(`${config.dataDirectory}/${snapshotFileName(linkId)}`).exists();
  try {
    await sweepInbox(config.inboxDirectory, snapshotExists);
  } catch (error) {
    console.error('Sweeping the inbox failed', error);
  }
};

setInterval(() => {
  sweep().catch(() => undefined);
}, SWEEP_EVERY_MS).unref();
sweep().catch(() => undefined);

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
