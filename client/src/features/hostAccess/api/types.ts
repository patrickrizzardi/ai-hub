import type { ServerView } from '@shared/validation/Server';

/*
 * The shapes of the routes the hostAccess screens call that the shared schemas do not carry yet:
 * per-agent ssh access and the host-key fetch (card #425). Dates are ISO strings, as on the wire.
 */

/** A server as the API shows it; `hostKeyChangedAt` is set when a connect saw a different host key. */
export type ServerRow = ServerView & { readonly hostKeyChangedAt?: string | null };

/** An agent's ssh access: the live base grant, or a revoked one. `expiresAt` null is no limit. */
export interface SshAccess {
  readonly id: number;
  readonly agentId: number;
  readonly kind: 'base' | 'layer';
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly revokedAt: string | null;
}

/** GET /agents/:id/ssh-access: the live rows only. */
export interface SshAccessView {
  readonly base: SshAccess | null;
  readonly layer: SshAccess | null;
}

/** POST /servers/:id/host-key/fetch: the key the server offered. Nothing is pinned by it. */
export interface HostKeyOffer {
  readonly fingerprint: string;
  readonly keyType: string;
}
