import * as v from 'valibot';
import { objectMessage } from './Secret';

/*
 * Sign-up, sign-in and changing a password (server/transport/http/auth.ts). The server parses each body with these
 * schemas, and the client can run the same ones to show each message under its field before it
 * sends anything. A 400 carries one issue per failing field, `path` the field's name; each pipe
 * stops at its first failure, so a field has at most one message.
 *
 * Names and emails are trimmed, and an email is lowercased, before anything stores or looks one up:
 * `Ann@Example.com ` and `ann@example.com` are one account.
 */

export const NAME_MAX = 100;
// the longest address SMTP can deliver to (RFC 5321)
export const EMAIL_MAX = 254;
export const PASSWORD_MIN = 8;

const NAME_MESSAGE = 'Enter your name.';
const EMAIL_MESSAGE = 'Enter a valid email.';
const PASSWORD_MESSAGE = `Password must be at least ${PASSWORD_MIN} characters.`;
const LOGIN_PASSWORD_MESSAGE = 'Enter your password.';

// The object's own message: a field left out gets its field's message, as a wrong value would, and
// a field the schema does not take gets objectMessage's.
const fieldMessages =
  (messages: Record<string, string>) =>
  (issue: v.BaseIssue<unknown>): string => {
    const key = issue.path?.[0]?.key;
    return (typeof key === 'string' ? messages[key] : undefined) ?? objectMessage(issue);
  };

const EmailSchema = v.pipe(
  v.string(EMAIL_MESSAGE),
  v.trim(),
  v.toLowerCase(),
  v.maxLength(EMAIL_MAX, EMAIL_MESSAGE),
  v.email(EMAIL_MESSAGE),
);

/*
 * A password is kept as given, never trimmed: spaces are characters the owner typed. There is no
 * upper limit here. Bun.password's bcrypt pre-hashes a password longer than 72 bytes with SHA-512
 * instead of cutting it off (checked on Bun 1.4.4: a 73-byte password does not verify against its
 * first 72 bytes, and two 200-byte passwords that differ in the last byte do not match), so every
 * byte counts, and the body size limit bounds how much is hashed.
 */
export const NewPasswordSchema = v.pipe(
  v.string(PASSWORD_MESSAGE),
  v.minLength(PASSWORD_MIN, PASSWORD_MESSAGE),
);

// POST /api/v1/auth/signup
export const SignupSchema = v.config(
  v.strictObject(
    {
      name: v.pipe(
        v.string(NAME_MESSAGE),
        v.trim(),
        v.minLength(1, NAME_MESSAGE),
        v.maxLength(NAME_MAX, `Name must be at most ${NAME_MAX} characters.`),
      ),
      email: EmailSchema,
      password: NewPasswordSchema,
    },
    fieldMessages({ name: NAME_MESSAGE, email: EMAIL_MESSAGE, password: PASSWORD_MESSAGE }),
  ),
  { abortPipeEarly: true },
);
export type Signup = v.InferOutput<typeof SignupSchema>;

// POST /api/v1/auth/login. The password is only required: whether it is right is the server's
// answer, the same 401 for a wrong one as for an unknown email.
export const LoginSchema = v.config(
  v.strictObject(
    {
      email: EmailSchema,
      password: v.pipe(v.string(LOGIN_PASSWORD_MESSAGE), v.minLength(1, LOGIN_PASSWORD_MESSAGE)),
    },
    fieldMessages({ email: EMAIL_MESSAGE, password: LOGIN_PASSWORD_MESSAGE }),
  ),
  { abortPipeEarly: true },
);
export type Login = v.InferOutput<typeof LoginSchema>;

const CURRENT_PASSWORD_MESSAGE = 'Enter your current password.';

// POST /api/v1/auth/password, signed in. The new password follows the sign-up rule; whether the
// current one is right is the server's answer (WRONG_CURRENT_PASSWORD under currentPassword).
export const ChangePasswordSchema = v.config(
  v.strictObject(
    {
      currentPassword: v.pipe(
        v.string(CURRENT_PASSWORD_MESSAGE),
        v.minLength(1, CURRENT_PASSWORD_MESSAGE),
      ),
      newPassword: NewPasswordSchema,
    },
    fieldMessages({ currentPassword: CURRENT_PASSWORD_MESSAGE, newPassword: PASSWORD_MESSAGE }),
  ),
  { abortPipeEarly: true },
);
export type ChangePassword = v.InferOutput<typeof ChangePasswordSchema>;

// The signed-in user as every auth answer shows them: never the password hash.
export const AuthUserSchema = v.object({
  id: v.number(),
  name: v.string(),
  email: v.string(),
});
export type AuthUser = v.InferOutput<typeof AuthUserSchema>;

// The body of a 201 from signup, a 200 from login, and a 200 from GET /api/v1/auth/me.
export const AuthResponseSchema = v.object({ user: AuthUserSchema });
export type AuthResponse = v.InferOutput<typeof AuthResponseSchema>;

// The answers the sign-in page shows as they are.
export const WRONG_CREDENTIALS = 'Email or password is wrong.';
export const EMAIL_TAKEN = 'That email already has an account.';
export const TOO_MANY_ATTEMPTS = 'Too many attempts. Try again in a minute.';
export const WRONG_CURRENT_PASSWORD = 'Current password is wrong.';
