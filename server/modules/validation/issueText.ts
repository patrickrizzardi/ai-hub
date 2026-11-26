import * as v from 'valibot';

/*
 * The one place that words a valibot issue for a person or agent reading a refusal (a hub tool's
 * error text, a notes or artifacts 'invalid input' list). valibot's own defaults read like parser
 * internals: a missing key says `Invalid key: Expected "traps" but received undefined`, which hid
 * that the key was simply not sent. Only the defaults of a schema's own type check are reworded; a
 * message a schema sets itself ('Required', custom text) and the default of a pipe action
 * (`Invalid length: Expected >=1 but received 0`) are kept as written.
 */

const expectedWords: Readonly<Record<string, string>> = {
  string: 'a string',
  number: 'a number',
  boolean: 'a boolean',
  bigint: 'a bigint',
  Object: 'an object',
  Array: 'an array',
  Date: 'a date',
};

// What the caller sent, as a short phrase: by its type, so a 100 KB string is not echoed back.
const describeInput = (input: unknown): string => {
  if (input === null) return 'null';
  if (Array.isArray(input)) return 'an array';
  if (typeof input === 'object') return 'an object';
  return `a ${typeof input}`;
};

// A literal (`"low"`, `3`) is compared by value, so the caller needs the value they sent, not its type.
const isLiteralExpectation = (expected: string): boolean => /["\d]/u.test(expected);

const isDefaultSchemaMessage = (issue: v.BaseIssue<unknown>): boolean => {
  if (issue.kind !== 'schema' || !issue.message.startsWith('Invalid ')) return false;
  const tail =
    issue.expected === null
      ? `: Received ${issue.received}`
      : `: Expected ${issue.expected} but received ${issue.received}`;
  return issue.message.endsWith(tail);
};

const lastStep = (issue: v.BaseIssue<unknown>): v.IssuePathItem | undefined =>
  issue.path === undefined ? undefined : issue.path[issue.path.length - 1];

// O(k) time and memory in the length of the expected-type text: rewords one issue, keeps a custom one.
export const issueText = (issue: v.BaseIssue<unknown>): string => {
  if (!isDefaultSchemaMessage(issue)) return issue.message;
  const step = lastStep(issue);
  const isKeyIssue = issue.message.startsWith('Invalid key:') && step?.origin === 'key';
  if (isKeyIssue && issue.expected === 'never') return 'not accepted (unknown key)';
  if (issue.input === undefined) return 'missing (required)';
  if (issue.expected === null) return issue.message;
  const expected = issue.expected
    .replace(/^\((.*)\)$/u, '$1')
    .split(' | ')
    .map((option) => expectedWords[option] ?? option)
    .join(' or ');
  const got = isLiteralExpectation(issue.expected) ? issue.received : describeInput(issue.input);
  return `expected ${expected}, got ${got}`;
};

// A schema's refusal in one line, each field by its dotted path (`fallbackPath` when the issue has
// none: the whole input was refused). O(n) time and memory in the number of issues.
export const issuesText = (
  issues: ReadonlyArray<v.BaseIssue<unknown>>,
  fallbackPath = 'input',
): string =>
  issues.map((issue) => `${v.getDotPath(issue) ?? fallbackPath}: ${issueText(issue)}`).join('; ');
