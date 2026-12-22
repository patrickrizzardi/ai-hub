import * as v from 'valibot';

import { AccountCreateSchema, AccountPatchSchema } from '@shared/validation/Account';

export interface AccountProblems {
  readonly name: string | null;
  readonly token: string | null;
  readonly other: string | null;
}

const NO_PROBLEMS: AccountProblems = { name: null, token: null, other: null };

const nameProblemWords = (issue: v.BaseIssue<unknown>): string => {
  switch (issue.type) {
    case 'max_length':
      return `Use at most ${String(issue.requirement)} characters.`;
    case 'min_length':
      return 'Give the account a name.';
    case 'regex':
      return 'Keep the name on one line.';
    default:
      return issue.message;
  }
};

const accountProblems = (schema: v.GenericSchema, body: unknown): AccountProblems => {
  const parsed = v.safeParse(schema, body);
  if (parsed.success) {
    return NO_PROBLEMS;
  }
  const nameIssue = parsed.issues.find((issue) => v.getDotPath(issue) === 'name');
  const tokenIssue = parsed.issues.find((issue) => v.getDotPath(issue) === 'token');
  const otherIssue = parsed.issues.find(
    (issue) => !['name', 'token'].includes(v.getDotPath(issue) ?? ''),
  );
  return {
    name: nameIssue === undefined ? null : nameProblemWords(nameIssue),
    token: tokenIssue?.message ?? null,
    other: otherIssue?.message ?? null,
  };
};

export const hasProblem = (problems: AccountProblems): boolean =>
  problems.name !== null || problems.token !== null || problems.other !== null;

export const createProblems = (body: unknown): AccountProblems =>
  accountProblems(AccountCreateSchema, body);

export const patchProblems = (patch: object): AccountProblems =>
  Object.keys(patch).length === 0 ? NO_PROBLEMS : accountProblems(AccountPatchSchema, patch);
