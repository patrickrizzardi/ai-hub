import { createHash, randomBytes } from 'node:crypto';
import { Op, QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import AuthSession from '../../database/models/AuthSession';
import { SESSION_TOKEN_PATTERN } from '../../../shared/utils/patterns';

/*
 * Sign-in sessions (migration 87). A session token is 32 random bytes, base64url, 43 characters; it
 * goes to the browser in the session cookie (transport/sessionCookie.ts) and nowhere else. The
 * table keeps only its SHA-256, so a read of the database signs nobody in. A token is plain random
 * bytes rather than a signed value: the lookup is what proves it, so a token the table does not
 * hold is no session, whatever it looks like.
 *
 * A session slides: it starts SESSION_TTL_SECONDS long, and a signed-in request that finds less
 * than SESSION_RENEW_BELOW_SECONDS left moves its end to SESSION_TTL_SECONDS from now (renewSession,
 * called by the sign-in hook, transport/hooks/auth.ts), so a session in use does not end under an
 * open page, and the row is written at most about once a day. SESSION_MAX_SECONDS after sign-in is
 * an absolute cap that no renewal passes: however much the session is used, its holder signs in
 * again by then. An expired row is never honoured; a user's expired rows are deleted when that user
 * signs in again, and the rest go with the user.
 */

const DAY_SECONDS = 24 * 60 * 60;
// how long a session lasts from sign-in, and from each renewal
export const SESSION_TTL_SECONDS = 30 * DAY_SECONDS;
// a request renews a session only once less than this is left, so most requests write nothing
export const SESSION_RENEW_BELOW_SECONDS = 29 * DAY_SECONDS;
// the absolute cap, counted from sign-in (createdAt); no renewal moves the end past it
export const SESSION_MAX_SECONDS = 90 * DAY_SECONDS;

const TOKEN_PATTERN = SESSION_TOKEN_PATTERN;

const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();

// A new session for the user; returns its token, which only the caller ever holds.
export const createSession = async (
  userId: number,
  transaction: Transaction | null = null,
): Promise<string> => {
  const token = randomBytes(32).toString('base64url');
  await AuthSession.create(
    {
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000),
    },
    { transaction },
  );
  return token;
};

// A live session: which row it is, whose, when it began and when it stops being honoured.
export interface SignInSession {
  id: number;
  userId: number;
  createdAt: Date;
  expiresAt: Date;
}

const LIVE_SESSION = `SELECT "id", "userId", "createdAt", "expiresAt" FROM "authSessions"`;

// The unexpired session this token is, or null. A value that cannot be a token is refused before
// any query.
export const findSession = async (token: string): Promise<SignInSession | null> => {
  if (!TOKEN_PATTERN.test(token)) return null;
  const [row] = await sequelize.query<SignInSession>(
    `${LIVE_SESSION} WHERE "tokenHash" = $1 AND "expiresAt" > now()`,
    { bind: [hashToken(token)], type: QueryTypes.SELECT },
  );
  return row ?? null;
};

// The session with this id while it is unexpired, or null once it is deleted or past its end. A
// websocket's expiry timer (transport/ws/register.ts) asks it, so a renewal keeps the socket open.
export const findLiveSession = async (id: number): Promise<SignInSession | null> => {
  const [row] = await sequelize.query<SignInSession>(
    `${LIVE_SESSION} WHERE "id" = $1 AND "expiresAt" > now()`,
    { bind: [id], type: QueryTypes.SELECT },
  );
  return row ?? null;
};

// Where a renewal at `now` moves this session's end, or null when it stays: more than
// SESSION_RENEW_BELOW_SECONDS are left, or the end already sits at the absolute cap.
const renewedExpiry = (session: SignInSession, now: number): Date | null => {
  const end = session.expiresAt.getTime();
  if (end - now >= SESSION_RENEW_BELOW_SECONDS * 1000) return null;
  const next = Math.min(
    now + SESSION_TTL_SECONDS * 1000,
    session.createdAt.getTime() + SESSION_MAX_SECONDS * 1000,
  );
  return next > end ? new Date(next) : null;
};

/*
 * Renews a live session a request found (findSession): the session with its new end, or null when
 * it is not due or was not written. The write moves the end only forward and only on a row still
 * live, so two requests renewing at once, or a sign-out racing one, never revive or shorten it.
 */
export const renewSession = async (session: SignInSession): Promise<SignInSession | null> => {
  const now = Date.now();
  const expiresAt = renewedExpiry(session, now);
  if (expiresAt === null) return null;
  const [written] = await AuthSession.update(
    { expiresAt },
    { where: { id: session.id, expiresAt: { [Op.gt]: new Date(now), [Op.lt]: expiresAt } } },
  );
  return written === 0 ? null : { ...session, expiresAt };
};

// Ends this session (its id, from findSession).
export const deleteSession = async (id: number): Promise<void> => {
  await AuthSession.destroy({ where: { id } });
};

// Ends every session of the user but `keepId`, expired ones included; returns the ids it ended, for
// the caller to close what each one has open once the transaction commits.
export const deleteOtherSessions = async (
  userId: number,
  keepId: number,
  transaction: Transaction,
): Promise<Array<number>> => {
  const rows = await sequelize.query<{ id: number }>(
    `DELETE FROM "authSessions" WHERE "userId" = $1 AND "id" <> $2 RETURNING "id"`,
    { bind: [userId, keepId], type: QueryTypes.SELECT, transaction },
  );
  return rows.map((row) => row.id);
};

export const deleteExpiredSessions = async (
  userId: number,
  transaction: Transaction | null = null,
): Promise<void> => {
  await AuthSession.destroy({
    where: { userId, expiresAt: { [Op.lte]: new Date() } },
    transaction,
  });
};
