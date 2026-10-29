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
 *
 * The URL carries Dragonfly's password and has no fallback: a URL without it would connect and then
 * fail every command, which is the degraded mode above and would leave requests unlimited without
 * saying so. compose.yml builds it from the root .env.
 */
export const createRateLimitClient = async (): Promise<ReturnType<typeof createClient>> => {
  const url = Bun.env['DRAGONFLY_URL'];
  if (url === undefined || url === '') throw new Error('DRAGONFLY_URL is not set');
  const client = createClient({ url });
  // an error event with no listener would crash the process
  client.on('error', (error: unknown) => {
    log.error('Dragonfly connection error', error);
  });
  await client.connect();
  return client;
};
