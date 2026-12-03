import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import McpOAuthFlow from '../../database/models/McpOAuthFlow';
import { McpOAuthSettingsSchema } from '../../../shared/validation/McpServer';
import { activeKeyring, openBound, sealBound } from '../secrets/crypto';

/*
 * The Connects that have started and not yet come back (migration 148, models/McpOAuthFlow.ts).
 *
 * `state` is 32 random bytes the provider echoes back; only its SHA-256 is stored, and the flow's
 * secrets (PKCE verifier, client ID and secret) are sealed in one value. The callback takes the
 * flow with one DELETE ... RETURNING, so of any number of concurrent or replayed callbacks exactly
 * one gets it, and an expired one is spent too. The flow names the user and server that started it:
 * the callback has no session of its own to learn them from.
 */

export const FLOW_TTL_MS = 10 * 60_000;
const SEALED_CONTEXT = 'mcpOAuthFlows:sealed';

const FlowSecretsSchema = v.strictObject({
  codeVerifier: v.string(),
  clientId: v.string(),
  clientSecret: v.nullable(v.string()),
  // the method the server named when it registered the client; null: pick from the metadata
  tokenAuthMethod: v.nullable(v.string()),
  serverUrl: v.string(),
  redirectUri: v.string(),
  authorizationServerUrl: v.string(),
  tokenEndpoint: v.string(),
  issuer: v.nullable(v.string()),
  requiresIssuerParameter: v.boolean(),
  resource: v.nullable(v.string()),
  tokenAuthMethods: v.optional(v.array(v.string())),
  settings: McpOAuthSettingsSchema,
});
export type FlowSecrets = v.InferOutput<typeof FlowSecretsSchema>;

export interface ConsumedFlow {
  userId: number;
  mcpServerId: number;
  secrets: FlowSecrets;
}

export const newState = (): string => randomBytes(32).toString('base64url');

const hashOfState = (state: string): string => createHash('sha256').update(state).digest('hex');

/*
 * Saves a flow under `state` and answers when it expires. Expired flows of this user are deleted
 * on the way, so the table holds at most ten minutes of Connects: no sweep job.
 */
export const saveFlow = async (
  userId: number,
  mcpServerId: number,
  state: string,
  secrets: FlowSecrets,
): Promise<Date> => {
  const sealed = sealBound(activeKeyring(), JSON.stringify(secrets), SEALED_CONTEXT);
  const expiresAt = new Date(Date.now() + FLOW_TTL_MS);
  await sequelize.transaction(async (transaction) => {
    await sequelize.query(
      `DELETE FROM "mcpOAuthFlows" WHERE "userId" = $1 AND "expiresAt" <= now()`,
      { bind: [userId], transaction },
    );
    await McpOAuthFlow.create(
      {
        userId,
        mcpServerId,
        stateHash: hashOfState(state),
        sealedCiphertext: sealed.ciphertext,
        sealedNonce: sealed.nonce,
        sealedKeyVersion: sealed.keyVersion,
        expiresAt,
      },
      { transaction },
    );
  });
  return expiresAt;
};

interface FlowRow {
  userId: number | string;
  mcpServerId: number | string;
  sealedCiphertext: Buffer;
  sealedNonce: Buffer;
  sealedKeyVersion: number;
  expiresAt: Date;
}

/*
 * The flow `state` belongs to, deleted by this call, or null when there is none, it expired, or its
 * sealed secrets do not open (the row is spent in every case). One statement, O(1) by the unique
 * index on the hash.
 */
export const consumeFlow = async (state: string): Promise<ConsumedFlow | null> => {
  const rows = await sequelize.query<FlowRow>(
    `DELETE FROM "mcpOAuthFlows" WHERE "stateHash" = $1
     RETURNING "userId", "mcpServerId", "sealedCiphertext", "sealedNonce", "sealedKeyVersion", "expiresAt"`,
    { bind: [hashOfState(state)], type: QueryTypes.SELECT },
  );
  const [row] = rows;
  if (row === undefined || row.expiresAt.getTime() <= Date.now()) return null;
  try {
    const text = openBound(
      activeKeyring(),
      {
        ciphertext: row.sealedCiphertext,
        nonce: row.sealedNonce,
        keyVersion: row.sealedKeyVersion,
      },
      SEALED_CONTEXT,
    );
    const secrets = v.safeParse(FlowSecretsSchema, JSON.parse(text));
    if (!secrets.success) return null;
    return {
      userId: Number(row.userId),
      mcpServerId: Number(row.mcpServerId),
      secrets: secrets.output,
    };
  } catch {
    return null;
  }
};

// When the latest unfinished Connect of this server expires, null when none is open.
export const pendingUntil = async (userId: number, mcpServerId: number): Promise<Date | null> => {
  const latest = await McpOAuthFlow.max<Date, McpOAuthFlow>('expiresAt', {
    where: { userId, mcpServerId },
  });
  return latest instanceof Date && latest.getTime() > Date.now() ? latest : null;
};
