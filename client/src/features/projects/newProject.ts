import type { ProjectInput } from '@shared/validation/Project';
import { ProjectInputSchema } from '@shared/validation/Project';
import * as v from 'valibot';

import type { ApiError } from '../library/api/http';

export type ProjectSource = 'github' | 'local';

/** What the New project dialog holds while it is being filled in. */
export interface NewProjectForm {
  readonly name: string;
  readonly source: ProjectSource;
  readonly githubUrl: string;
  readonly description: string;
}

/** The fields a message can sit under; the names are the request body's, as the server's 400 uses. */
export type NewProjectField = 'name' | 'githubUrl' | 'description';

export type NewProjectErrors = Partial<Record<NewProjectField, string>>;

const fieldNames: ReadonlySet<string> = new Set<NewProjectField>([
  'name',
  'githubUrl',
  'description',
]);

const isField = (path: string): path is NewProjectField => fieldNames.has(path);

/** The request body the form stands for: a local project sends no `githubUrl`. */
export const bodyOf = (form: NewProjectForm): Record<string, string> => ({
  name: form.name,
  description: form.description,
  ...(form.source === 'github' ? { githubUrl: form.githubUrl.trim() } : {}),
});

/** The first message for each field among `issues`; issues on any other path are left out. */
const firstByField = (
  issues: ReadonlyArray<{ readonly path: string; readonly message: string }>,
): NewProjectErrors =>
  issues.reduce<NewProjectErrors>(
    (found, issue) =>
      isField(issue.path) && found[issue.path] === undefined
        ? { ...found, [issue.path]: issue.message }
        : found,
    {},
  );

/**
 * Checks the form against the same schema the server parses the body with
 * (`ProjectInputSchema`), so a refusal shows before the round trip and the rules live in one
 * place. An empty name or address gets a sentence of its own; every other message is the schema's.
 */
export const checkNewProject = (
  form: NewProjectForm,
): { readonly body: ProjectInput } | { readonly errors: NewProjectErrors } => {
  const parsed = v.safeParse(ProjectInputSchema, bodyOf(form));
  const errors: NewProjectErrors = {
    ...(parsed.success
      ? {}
      : firstByField(
          parsed.issues.map((issue) => ({
            path: v.getDotPath(issue) ?? '',
            message: issue.message,
          })),
        )),
    ...(form.name.trim() === '' ? { name: 'Give the project a name.' } : {}),
    ...(form.source === 'github' && form.githubUrl.trim() === ''
      ? { githubUrl: 'Enter the repository URL.' }
      : {}),
  };
  return parsed.success && Object.keys(errors).length === 0 ? { body: parsed.output } : { errors };
};

/**
 * A refusal from POST /projects, read for the form: a 400's issues under the fields they name,
 * and whatever names no field (or any other failure) as one line for the dialog's foot.
 */
export const readRefusal = (
  error: ApiError,
): { readonly fields: NewProjectErrors; readonly other: string | null } => {
  const fields = firstByField(error.issues);
  return { fields, other: Object.keys(fields).length === 0 ? error.message : null };
};
