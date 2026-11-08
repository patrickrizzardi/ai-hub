/*
 * A refusal of sign-up or sign-in whose message is safe to show (shared/validation/Auth.ts holds
 * the texts). `kind` maps to an HTTP status (transport/errors.ts): 'invalidCredentials' is 401, the
 * one answer for an unknown email and a wrong password alike; 'conflict' is 409, an email that
 * already has an account.
 */

export type AuthErrorKind = 'invalidCredentials' | 'conflict';

export class AuthError extends Error {
  readonly kind: AuthErrorKind;

  constructor(message: string, kind: AuthErrorKind) {
    super(message);
    this.kind = kind;
  }
}
