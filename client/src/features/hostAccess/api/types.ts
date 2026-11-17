import type { HostKeyFetchView, ServerView } from '@shared/validation/Server';
import type { SshAccessLevel, SshAccessState, SshAccessView } from '@shared/validation/SshAccess';

export type { SshAccessLevel };

/*
 * The shared shapes the server-access screens use, under the names they read best by. Dates are
 * ISO strings, as on the wire.
 */

/** A server as the API shows it. */
export type ServerRow = ServerView;

/** An agent's ssh grant: the live base or layer, or a revoked one. `expiresAt` null is no limit. */
export type SshAccess = SshAccessView;

/** GET /agents/:id/ssh-access: the live rows only. */
export type SshAccessLive = SshAccessState;

/** POST /servers/:id/host-key/fetch: the key the server offered. Nothing is pinned by it. */
export type HostKeyOffer = HostKeyFetchView;
