/*
 * A refusal of sign-up, sign-in or a password change whose message is safe to show
 * (shared/validation/Auth.ts holds the texts). `kind` maps to an HTTP status (transport/errors.ts):
 * 'invalidCredentials' is 401, the one answer for an unknown email and a wrong password alike;
 * 'conflict' is 409, an email that already has an account; 'wrongPassword' is 400 with the message
 * as an issue under `field`, the shape a refused field takes on sign-up; 'signedOut' is 401, the
 * caller's own session ended while the request ran.
 */

export type AuthErrorKind = 'invalidCredentials' | 'conflict' | 'wrongPassword' | 'signedOut';

export class AuthError extends Error {
  readonly kind: AuthErrorKind;
  // the body field the message is about, for a refusal shown under its field
  readonly field: string | undefined;

  constructor(message: string, kind: AuthErrorKind, field?: string) {
    super(message);
    this.kind = kind;
    this.field = field;
  }
}
