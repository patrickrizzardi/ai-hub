import net from 'node:net';
import tls from 'node:tls';
import { socketFor, vetDirectDatabaseAddress } from '../tunnel';
import type { DatabaseTarget } from './target';

export interface Dialer {
  endpoint: { path: string } | { host: string; port: number };
  open: () => net.Socket;
  tls: tls.ConnectionOptions | null;
}

export type DialResult = { ok: true; dialer: Dialer } | { ok: false; error: string };

const FORWARD_SETUP_SIGNAL_MS = 20_000;

const tlsOptionsOf = (target: DatabaseTarget): tls.ConnectionOptions | null =>
  target.tls
    ? {
        servername: target.host,
        rejectUnauthorized: true,
        ...(target.caPem === null ? {} : { ca: [...tls.rootCertificates, target.caPem] }),
      }
    : null;

export const dialerFor = async (
  target: DatabaseTarget,
  signal: AbortSignal,
): Promise<DialResult> => {
  const tlsOptions = tlsOptionsOf(target);
  if (target.bastionServerId !== null) {
    try {
      const { socketPath } = await socketFor(
        {
          userId: target.userId,
          serverId: target.bastionServerId,
          port: target.port,
          remoteHost: target.host,
        },
        AbortSignal.any([signal, AbortSignal.timeout(FORWARD_SETUP_SIGNAL_MS)]),
      );
      return {
        ok: true,
        dialer: {
          endpoint: { path: socketPath },
          open: () => net.createConnection({ path: socketPath }),
          tls: tlsOptions,
        },
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'the tunnel failed' };
    }
  }
  const vetted = await vetDirectDatabaseAddress(target.userId, target.entryName, target.host);
  if (!vetted.ok) return { ok: false, error: vetted.message };
  return {
    ok: true,
    dialer: {
      endpoint: { host: vetted.address, port: target.port },
      open: () => net.createConnection({ host: vetted.address, port: target.port }),
      tls: tlsOptions,
    },
  };
};
