import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';

const LOWEST_PORT = 10_000;
const HIGHEST_PORT = 29_999;
const ATTEMPTS = 100;

const isBindable = async (port) =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => {
      resolve(false);
    });
    probe.listen(port, '127.0.0.1', () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });

export const findFreePort = async (portsToAvoid = []) => {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const port = randomInt(LOWEST_PORT, HIGHEST_PORT + 1);
    if (!portsToAvoid.includes(port) && (await isBindable(port))) return port;
  }
  throw new Error(
    `No free port in ${LOWEST_PORT}-${HIGHEST_PORT} after ${ATTEMPTS} tries. Ports below the operating system's ephemeral range are used on purpose: a port picked from that range and left unbound while the run starts can be taken by the run's own outgoing connections. Free some ports in that range; picking from the ephemeral range again is not a fix.`,
  );
};
