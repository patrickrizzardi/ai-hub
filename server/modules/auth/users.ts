import { QueryTypes, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Account from '../../database/models/Account';
import User from '../../database/models/User';
import {
  ChangePasswordSchema,
  EMAIL_TAKEN,
  LoginSchema,
  SignupSchema,
  WRONG_CREDENTIALS,
  WRONG_CURRENT_PASSWORD,
} from '../../../shared/validation/Auth';
import type { AuthUser } from '../../../shared/validation/Auth';
import { AuthError } from './errors';
import { createSession, deleteExpiredSessions, deleteOtherSessions } from './sessions';

/*
 * Signing up, signing in and changing a password. A user is a name, an email and a bcrypt hash of their password
 * (Bun.password, cost BCRYPT_COST); the email is stored trimmed and lowercased, and looked up the
 * same way, which is what makes the case-sensitive unique index on users.email a case-insensitive
 * one. Signing up and signing in each return the user and a new session token (sessions.ts) for
 * the cookie.
 *
 * The cost is a parameter so the tests can hash at cost 4; everything else passes nothing and gets
 * BCRYPT_COST.
 */

export const BCRYPT_COST = 12;

export interface SignedIn {
  user: AuthUser;
  token: string;
}

const authUser = (user: User): AuthUser => ({ id: user.id, name: user.name, email: user.email });

const isEmailTaken = (error: unknown): boolean =>
  error instanceof UniqueConstraintError && error.errors.some((item) => item.path === 'email');

/*
 * Makes the user and, in the same transaction, the Claude account every user's sessions run on
 * (named 'Claude', the default, no token yet: the owner adds one in Settings › Secrets), then signs
 * them in. A taken email is a 409 from the unique index itself, so two sign-ups racing for one
 * address end with one account and a 409, never a 500.
 */
export const signUp = async (body: unknown, cost = BCRYPT_COST): Promise<SignedIn> => {
  const { name, email, password } = v.parse(SignupSchema, body);
  const hash = await Bun.password.hash(password, { algorithm: 'bcrypt', cost });
  try {
    return await sequelize.transaction(async (transaction) => {
      const user = await User.create({ name, email, password: hash }, { transaction });
      await Account.create(
        { userId: user.id, name: 'Claude', isDefault: true, weeklyReset: new Date() },
        { transaction },
      );
      return { user: authUser(user), token: await createSession(user.id, transaction) };
    });
  } catch (error) {
    if (isEmailTaken(error)) throw new AuthError(EMAIL_TAKEN, 'conflict');
    throw error;
  }
};

/*
 * The hash an unknown email is checked against, so that answer costs one bcrypt verify like a
 * wrong password does and its timing does not say which emails have accounts. It is made once per
 * cost, from random bytes, so no password matches it; createDummyHash starts it when the routes
 * are registered, before the first sign-in can wait on it.
 */
const dummyHashes = new Map<number, Promise<string>>();

export const createDummyHash = async (cost = BCRYPT_COST): Promise<string> => {
  let made = dummyHashes.get(cost);
  if (made === undefined) {
    made = Bun.password.hash(crypto.randomUUID(), { algorithm: 'bcrypt', cost });
    dummyHashes.set(cost, made);
    // a failed one is made afresh by the next caller rather than failing every sign-in after it
    made.catch(() => {
      if (dummyHashes.get(cost) === made) dummyHashes.delete(cost);
    });
  }
  return made;
};

const BCRYPT_HASH = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

// A stored value that is no bcrypt hash matches nothing, rather than failing the request, and is
// answered only after a verify against the dummy hash, so it takes as long as a wrong password.
// Bun answers such a value at once (it throws, or for another algorithm's hash returns false), so
// the check is on the value's form, before Bun sees it.
const verifies = async (password: string, hash: string, cost: number): Promise<boolean> => {
  if (!BCRYPT_HASH.test(hash)) {
    await Bun.password.verify(password, await createDummyHash(cost), 'bcrypt');
    return false;
  }
  return Bun.password.verify(password, hash, 'bcrypt').catch(() => false);
};

/*
 * Locks the user's row for the rest of the transaction and returns its stored hash, or undefined
 * when the user is gone. A password change takes the same lock, so whatever runs under it sees
 * either the hash before a change or the one after it, never a change half done.
 */
const lockedHash = async (
  userId: number,
  transaction: Transaction,
): Promise<string | undefined> => {
  const [row] = await sequelize.query<{ password: string }>(
    `SELECT "password" FROM "users" WHERE "id" = $1 FOR UPDATE`,
    { bind: [userId], type: QueryTypes.SELECT, transaction },
  );
  return row?.password;
};

/*
 * Signs in by email and password; an unknown email and a wrong password are the same 401 with the
 * same text. A successful sign-in also deletes the user's expired sessions.
 *
 * The password is checked before the transaction, so no bcrypt runs under a lock. The session is
 * then made under the user's row lock, and only while the stored hash is still the one the password
 * was checked against: a sign-in with the old password that a password change overtook is refused
 * like a wrong password, instead of leaving a session the change never ended.
 */
export const logIn = async (body: unknown, cost = BCRYPT_COST): Promise<SignedIn> => {
  const { email, password } = v.parse(LoginSchema, body);
  // unscoped: the default scope leaves the password hash out
  const user = await User.unscoped().findOne({ where: { email } });
  if (user === null) {
    await verifies(password, await createDummyHash(cost), cost);
    throw new AuthError(WRONG_CREDENTIALS, 'invalidCredentials');
  }
  if (!(await verifies(password, user.password, cost))) {
    throw new AuthError(WRONG_CREDENTIALS, 'invalidCredentials');
  }
  const token = await sequelize.transaction(async (transaction) => {
    if ((await lockedHash(user.id, transaction)) !== user.password) {
      throw new AuthError(WRONG_CREDENTIALS, 'invalidCredentials');
    }
    await deleteExpiredSessions(user.id, transaction);
    return createSession(user.id, transaction);
  });
  return { user: authUser(user), token };
};

/*
 * Changes the signed-in user's password, given the current one, and signs out every other session
 * of theirs; the calling session (`sessionId`) stays. Returns the ids of the sessions it ended, for
 * the route to close their sockets and editors once the change has committed.
 *
 * The stored hash is read only through the calling session, in one query, so the hash and whether
 * the session is live come from the same moment: a caller whose session has ended (signed out
 * elsewhere, or by another browser's change) is refused as signed out (401), never told that their
 * password is wrong. The current password is checked, and the new one hashed, before the
 * transaction, so no bcrypt runs under a lock. The transaction then locks the user's row and reads
 * the same way again, going ahead only if the session is still live and the hash is still the one
 * that was checked: two changes racing each other from two browsers run one after the other, and
 * the second is refused as signed out (the first one ended its session) instead of both signing
 * each other out.
 */
export const changePassword = async (
  userId: number,
  sessionId: number,
  body: unknown,
  cost = BCRYPT_COST,
): Promise<Array<number>> => {
  const { currentPassword, newPassword } = v.parse(ChangePasswordSchema, body);
  // the user's stored hash while this session of theirs is live, else a refusal as signed out
  const hashThroughSession = async (transaction: Transaction | null): Promise<string> => {
    const [row] = await sequelize.query<{ password: string }>(
      `SELECT "users"."password" FROM "users"
         JOIN "authSessions" ON "authSessions"."userId" = "users"."id"
         WHERE "users"."id" = $1 AND "authSessions"."id" = $2 AND "authSessions"."expiresAt" > now()`,
      { bind: [userId, sessionId], type: QueryTypes.SELECT, transaction },
    );
    if (row === undefined) throw new AuthError('Not signed in', 'signedOut');
    return row.password;
  };
  const checked = await hashThroughSession(null);
  if (!(await verifies(currentPassword, checked, cost))) {
    throw new AuthError(WRONG_CURRENT_PASSWORD, 'wrongPassword', 'currentPassword');
  }
  const hash = await Bun.password.hash(newPassword, { algorithm: 'bcrypt', cost });
  return sequelize.transaction(async (transaction) => {
    // the lock first, in a statement of its own, so the read after it sees whatever a change that
    // held the lock committed (a join locked in one statement would still see the session it ended)
    await lockedHash(userId, transaction);
    if ((await hashThroughSession(transaction)) !== checked) {
      throw new AuthError(WRONG_CURRENT_PASSWORD, 'wrongPassword', 'currentPassword');
    }
    await sequelize.query(
      `UPDATE "users" SET "password" = $2, "updatedAt" = now() WHERE "id" = $1`,
      {
        bind: [userId, hash],
        transaction,
      },
    );
    return deleteOtherSessions(userId, sessionId, transaction);
  });
};

export const findAuthUser = async (userId: number): Promise<AuthUser | null> => {
  const user = await User.findByPk(userId);
  return user === null ? null : authUser(user);
};
