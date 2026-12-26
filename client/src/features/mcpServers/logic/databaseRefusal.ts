import type { ApiError } from '../../library/api/http';
import type { DatabaseProblems, DatabaseRoute } from './databaseDraft';

const fieldOfIssuePath: Readonly<Record<string, keyof DatabaseProblems | 'password'>> = {
  name: 'name',
  'database.host': 'host',
  'database.port': 'port',
  'database.name': 'databaseName',
  'database.username': 'username',
  'database.password': 'password',
  'database.caPem': 'caPem',
  'database.bastionServerId': 'bastion',
};

const NAME_TAKEN_WORDS = 'already have an MCP server with that name';

export interface DatabaseRefusal {
  readonly problems: DatabaseProblems;
  readonly passwordProblem: string | null;
  readonly footMessage: string | null;
}

const footMessageOf = (error: ApiError, unplaced: ReadonlyArray<string>): string | null => {
  if (unplaced.length > 0) {
    return unplaced.join(' ');
  }
  return error.issues.length === 0 ? error.message : null;
};

const noRefusal: DatabaseRefusal = { problems: {}, passwordProblem: null, footMessage: null };

export const databaseRefusalOf = (
  error: ApiError | null,
  route: DatabaseRoute,
): DatabaseRefusal => {
  if (error === null) {
    return noRefusal;
  }
  const problems: DatabaseProblems = {};
  let passwordProblem: string | null = null;
  const unplaced: Array<string> = [];
  for (const issue of error.issues) {
    const field = fieldOfIssuePath[issue.path];
    if (field === undefined) {
      unplaced.push(issue.message);
    } else if (field === 'password') {
      passwordProblem ??= issue.message;
    } else {
      problems[field] ??= issue.message;
    }
  }
  if (error.issues.length === 0 && error.status === 409) {
    if (error.message.includes(NAME_TAKEN_WORDS)) {
      problems.name = error.message;
    } else if (route === 'bastion') {
      problems.bastion = error.message;
    }
  }
  return { problems, passwordProblem, footMessage: footMessageOf(error, unplaced) };
};
