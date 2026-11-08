import { UniqueConstraintError } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Account from '../../database/models/Account';
import User from '../../database/models/User';
import {
  EMAIL_TAKEN,
  LoginSchema,
  SignupSchema,
  WRONG_CREDENTIALS,
} from '../../../shared/validation/Auth';
import type { AuthUser } from '../../../shared/validation/Auth';
import { AuthError } from './errors';
import { createSession, deleteExpiredSessions } from './sessions';

/*
 * Signing up and signing in. A user is a name, an email and a bcrypt hash of their password
 * (Bun.password, cost BCRYPT_COST); the email is stored trimmed and lowercased, and looked up the
 * same way, which is what makes the case-sensitive unique index on users.email a case-insensitive
 * one. Each returns the user and a new session token (sessions.ts) for the cookie.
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
 * Signs in by email and password; an unknown email and a wrong password are the same 401 with the
 * same text. A successful sign-in also deletes the user's expired sessions.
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
  await deleteExpiredSessions(user.id);
  return { user: authUser(user), token: await createSession(user.id) };
};

export const findAuthUser = async (userId: number): Promise<AuthUser | null> => {
  const user = await User.findByPk(userId);
  return user === null ? null : authUser(user);
};
