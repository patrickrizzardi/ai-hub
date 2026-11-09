import * as v from 'valibot';

import { NewPasswordSchema } from '@shared/validation/Auth';

/*
 * What the Password card checks in the browser before it sends anything (docs/mockups/account.html,
 * states 7 and 8): the new password against the hub's own rule (shared/validation/Auth.ts, the
 * create-account one), and the confirmation against the new password. Both can fail at once, and
 * each message goes under its own field. The hub checks the length again, and only the hub knows
 * whether the current password is right.
 */

export const MISMATCH = 'Passwords do not match.';

export interface PasswordDraft {
  readonly newPassword: string;
  readonly confirm: string;
}

export interface PasswordProblems {
  readonly newPassword?: string;
  readonly confirm?: string;
}

export const passwordProblems = ({ newPassword, confirm }: PasswordDraft): PasswordProblems => {
  const length = v.safeParse(NewPasswordSchema, newPassword);
  return {
    ...(length.success ? {} : { newPassword: length.issues[0].message }),
    ...(confirm === newPassword ? {} : { confirm: MISMATCH }),
  };
};
