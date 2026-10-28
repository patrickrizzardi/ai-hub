import { createClient } from 'redis';
import { log } from './log';

/*
 * The Dragonfly connection (Redis protocol) the rate limiter keeps its counters in. Dragonfly,
 * not process memory, so limits survive a restart and hold across more than one server process.
 *
 * Dragonfly must be reachable at boot: connect() rejects and the server does not start, rather
 * than starting unlimited. After boot the library's store runs in "degraded mode" when the
 * connection fails: it logs and counts nothing, which means requests are NOT limited while
 * Dragonfly is down.
 */
export const createRateLimitClient = async (): Promise<ReturnType<typeof createClient>> => {
  const client = createClient({ url: Bun.env['DRAGONFLY_URL'] ?? 'redis://dragonfly:6379' });
  // an error event with no listener would crash the process
  client.on('error', (error: unknown) => {
    log.error('Dragonfly connection error', error);
  });
  await client.connect();
  return client;
};
