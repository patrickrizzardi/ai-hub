import type { Transaction } from 'sequelize';
import type McpServer from '../../database/models/McpServer';
import { peekMcpSecrets } from '../secrets/peekMcp';
import { readState } from './oauthState';

/*
 * What a server's view says about its stored OAuth sign-in (McpServerView.oauthClientSecretHeld,
 * oauthExpiresAt, oauthRenewable): facts read from the sealed sign-in itself (oauthState.ts), never
 * from how the last Connect ended, so they are right after the sign-in is removed, replaced or
 * renewed. None of them is a secret. A server with no OAuth sign-in, and one whose sign-in will not
 * open (sealed with another key, or damaged), has no client secret, no expiry and nothing to renew
 * with: its Test is what names the unreadable sign-in.
 */
export interface SignInSummary {
  clientSecretHeld: boolean;
  // ISO text of when the cached access token expires; null when none is cached or it never expires
  expiresAt: string | null;
  // a refresh token is held, so an expired access token is renewed on use
  renewable: boolean;
}

const NO_SIGN_IN: SignInSummary = { clientSecretHeld: false, expiresAt: null, renewable: false };

const isoOf = (epochMs: number | null): string | null => {
  if (epochMs === null) return null;
  const date = new Date(epochMs);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/*
 * The summary of each server's sign-in by server id: one query per owner and one decryption per
 * OAuth server, no use stamped. O(n) in the servers.
 */
export const summarizeSignIns = async (
  servers: Array<McpServer>,
  transaction?: Transaction,
): Promise<Map<number, SignInSummary>> => {
  const summaries = new Map<number, SignInSummary>();
  const signedIn = servers.filter((server) => server.oauthSecretId !== null);
  for (const userId of new Set(signedIn.map((server) => server.userId))) {
    const owned = signedIn.filter((server) => server.userId === userId);
    const values = await peekMcpSecrets(
      userId,
      owned.flatMap((server) => (server.oauthSecretId === null ? [] : [server.oauthSecretId])),
      transaction,
    );
    for (const server of owned) {
      const value = server.oauthSecretId === null ? undefined : values.get(server.oauthSecretId);
      const state = value === undefined || value === null ? null : readState(value);
      if (state === null) continue;
      summaries.set(server.id, {
        clientSecretHeld: state.clientSecret !== null,
        expiresAt: isoOf(state.accessExpiresAt),
        renewable: state.refreshToken !== null,
      });
    }
  }
  return summaries;
};

export const summaryOf = (summaries: Map<number, SignInSummary>, serverId: number): SignInSummary =>
  summaries.get(serverId) ?? NO_SIGN_IN;
