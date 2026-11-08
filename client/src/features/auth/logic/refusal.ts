import { ApiError } from '../../library/api/http';

/*
 * What a refused sign-in or sign-up shows, and where. A 400 carries one issue per failing field
 * (shared/validation/Auth.ts), `path` the field's name; each lands under its own field. Anything
 * that names no field on the form (the body as a whole, a field the form does not have, or no
 * issues at all) goes to the banner above the button, so no message is lost.
 */

export interface Refusal<Field extends string> {
  /** One message per field, the first the hub gave for it. */
  readonly fields: Partial<Record<Field, string>>;
  /** Messages for the banner, in the order they arrived; empty when every message has a field. */
  readonly banner: ReadonlyArray<string>;
}

/** What the browser shows when it could not reach the hub at all. */
export const UNREACHABLE = 'Could not reach the hub. Check your connection and try again.';

export const refusalOf = <Field extends string>(
  error: unknown,
  formFields: ReadonlyArray<Field>,
): Refusal<Field> => {
  if (!(error instanceof ApiError)) {
    return { fields: {}, banner: [UNREACHABLE] };
  }
  const fields: Partial<Record<Field, string>> = {};
  const banner: Array<string> = [];
  for (const issue of error.issues) {
    const field = formFields.find((name) => name === issue.path);
    if (field === undefined) {
      banner.push(issue.message);
    } else {
      fields[field] ??= issue.message;
    }
  }
  if (error.issues.length === 0) {
    banner.push(error.message);
  }
  return { fields, banner };
};
