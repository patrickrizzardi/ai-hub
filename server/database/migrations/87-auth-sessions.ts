import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The hub's sign-in sessions (modules/auth/sessions.ts): one row per signed-in browser.
 *
 * authSessions.tokenHash: the SHA-256 of the session token, 32 bytes. The token itself lives only in
 * the browser's hub_session cookie, so a read of this table hands nobody a session. Unique, since
 * a lookup by it is how every request finds its user.
 * authSessions.expiresAt: 30 days after sign-in, moved forward by use up to 90 days after it
 * (createdAt; modules/auth/sessions.ts); a row past it is never honoured, and a user's expired rows
 * are deleted when that user signs in again.
 * Deleting the user deletes their sessions.
 *
 * Only adds: one table. The down drops it, which signs every browser out.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "authSessions" (
       "id" BIGSERIAL PRIMARY KEY,
       "userId" BIGINT NOT NULL,
       "tokenHash" BYTEA NOT NULL,
       "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "authSessions_user_fkey" FOREIGN KEY ("userId")
         REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "authSessions_tokenHash_key" UNIQUE ("tokenHash"),
       CONSTRAINT "authSessions_tokenHash_check" CHECK (octet_length("tokenHash") = 32)
     )`,
  );
  await run(transaction, 'CREATE INDEX "authSessions_userId" ON "authSessions" ("userId")');
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "authSessions"');
};
