/*
 * The tuning fixture for RELEVANCE matching: a user's library of rules and messages, each with the
 * rules it must bring up. relevance-eval.test.ts runs it against the real embedding model, and the
 * constants in modules/relevance/findRelevantRules.ts are tuned to it. When the model, its
 * quantization, the pooling, the query prefix or the rule text recipe changes, tune those constants
 * on this file again.
 *
 * The rules are written the way the rule-kind comment asks: the description names the situation the
 * rule applies to. A message either calls for rules (`brings`) or for none (`brings: []`).
 */

export interface FixtureRule {
  name: string;
  description: string;
  content: string;
}

export interface FixtureMessage {
  // what the case tests: a direct request, a paraphrase, several topics, no rule at all, or a
  // technical message that sounds like some rule's field and is not covered by any
  kind: 'direct' | 'paraphrase' | 'multi-topic' | 'unrelated' | 'hard negative';
  message: string;
  // names of rules that must be among the chosen ones. A message that calls for rules may bring
  // others too (choosing generously is the design); one that calls for none may choose only the
  // `tolerated` rules.
  brings: Array<string>;
  // the rules a message that calls for none is known to bring at the current constants: measured
  // false positives, kept so any new one fails the test
  tolerated?: Array<string>;
}

export const fixtureRules: Array<FixtureRule> = [
  {
    name: 'Authentication standards',
    description:
      'Applies when building or changing anything that signs users in, issues sessions or tokens, or checks who is calling',
    content:
      'Hash passwords with argon2id, never a fast hash. Sessions live in httpOnly, secure, sameSite cookies; never put a token in a URL or in local storage. Rate limit every sign-in and reset endpoint by account and by address. Answer a failed sign-in with one message that does not say whether the account exists. Compare secrets in constant time. Never log a credential.',
  },
  {
    name: 'Database migrations',
    description:
      'Applies when changing the database schema: adding or altering tables, columns, constraints or indexes, or rewriting stored data',
    content:
      'Every migration has an up and a down and runs in one transaction. Add a column as nullable first, backfill in batches, then add the constraint. Never drop a column in the release that stops using it. Create indexes concurrently on large tables. Test the migration against a copy of realistic data.',
  },
  {
    name: 'API error responses',
    description:
      'Applies when writing HTTP endpoints or handlers that answer a client with an error or a status code',
    content:
      'Answer with a JSON body of the shape {"error": "message"} and the right status: 400 for bad input, 401 unsigned, 403 forbidden, 404 missing or not yours, 409 conflict. Never include a stack trace, a SQL fragment or a file path in a response. Log the detail on the server instead.',
  },
  {
    name: 'Logging conventions',
    description: 'Applies when adding log lines, debug output or error reporting to code',
    content:
      'Log structured JSON with a level, a message and the ids involved. Use error only for what needs a person, warn for what recovered, info for lifecycle events. Never log secrets, tokens or personal data. Do not log inside a tight loop.',
  },
  {
    name: 'Commit messages',
    description:
      'Applies when committing changes, or writing a pull request description or a changelog entry',
    content:
      'Start with a short imperative subject of at most 72 characters, then a blank line, then why the change was made, not what the diff shows. One logical change per commit. Reference the issue by number. Never amend a commit that was pushed.',
  },
  {
    name: 'Code review checklist',
    description:
      "Applies when reviewing someone else's diff or pull request and deciding whether it is ready to merge",
    content:
      'Read the tests first. Check that every new branch is exercised, that errors are handled, and that nothing was added the task did not ask for. Separate blocking problems from suggestions and label each. Approve only code you would be willing to be paged for.',
  },
  {
    name: 'Accessible interfaces',
    description:
      'Applies when building user interface components, forms or pages that people see and operate',
    content:
      'Every input has a visible label. Everything reachable by mouse is reachable by keyboard, with a visible focus ring. Text contrast is at least 4.5 to 1. Never convey meaning by colour alone. Announce changes that happen without a page load to screen readers.',
  },
  {
    name: 'Writing tests',
    description: 'Applies when writing or changing automated tests, test fixtures or test helpers',
    content:
      'Test behaviour through the public interface, not private functions. One reason to fail per test, named for the bug it catches. No sleeps: wait on a condition. Use the real database, not a mock of the repository. A flaky test is fixed or deleted, never retried.',
  },
  {
    name: 'Secrets handling',
    description:
      'Applies when a task involves API keys, passwords, private keys, tokens or environment files',
    content:
      'Secrets come from the environment or a secrets manager and are never committed, even to a private repository. Keep a .env.example with names and no values. Rotate any secret that appears in a log, a chat or a commit. Give each environment its own keys.',
  },
  {
    name: 'Dependency policy',
    description:
      'Applies when adding, upgrading, pinning or removing a package, library or other third-party dependency',
    content:
      'Prefer the standard library. Before adding a package check its maintenance, its licence and how many dependencies it brings. Pin exact versions and commit the lockfile. Upgrade one major version at a time and run the full suite.',
  },
  {
    name: 'Incident response',
    description:
      'Applies when production is down or degraded, an alert is firing, or someone reports an outage',
    content:
      'Restore service first and find the cause afterwards: roll back before debugging. Post a status update every 30 minutes. Keep a timeline as you go. Write a blameless review within three days, with the fix and the check that would have caught it.',
  },
  {
    name: 'Pagination',
    description:
      'Applies when building endpoints or screens that return long lists of items, such as search results or history',
    content:
      'Page every list. Use a cursor, not an offset, for anything that grows. Cap the page size at 100 and say so in the response. Sort on a unique, stable key so no item is skipped or repeated between pages. Return the cursor for the next page, or null at the end.',
  },
];

export const fixtureMessages: Array<FixtureMessage> = [
  // direct: the message names the rule's own situation
  { kind: 'direct', message: 'build the login endpoint', brings: ['Authentication standards'] },
  {
    kind: 'direct',
    message: 'add a last_login column to the users table',
    brings: ['Database migrations'],
  },
  {
    kind: 'direct',
    message: 'write a unit test for the price calculator',
    brings: ['Writing tests'],
  },
  {
    kind: 'direct',
    message: 'review this pull request and tell me if it can merge',
    brings: ['Code review checklist'],
  },
  { kind: 'direct', message: 'commit these changes', brings: ['Commit messages'] },
  {
    kind: 'direct',
    message: 'the site is down and the pager is going off',
    brings: ['Incident response'],
  },
  {
    kind: 'direct',
    message: 'upgrade lodash to the latest major version',
    brings: ['Dependency policy'],
  },
  {
    kind: 'direct',
    message: 'add a log line when the payment fails',
    brings: ['Logging conventions'],
  },

  // paraphrase: the same situation, in words the rule does not use
  {
    kind: 'paraphrase',
    message: 'let people sign in with their email and password',
    brings: ['Authentication standards'],
  },
  {
    kind: 'paraphrase',
    message: 'where should the Stripe key live so the deploy can read it',
    brings: ['Secrets handling'],
  },
  {
    kind: 'paraphrase',
    message: 'make the signup form usable for someone with a screen reader',
    brings: ['Accessible interfaces'],
  },
  {
    kind: 'paraphrase',
    message: "return a 404 when the order doesn't exist",
    brings: ['API error responses'],
  },
  {
    kind: 'paraphrase',
    message: 'the orders page takes forever because it loads every order at once',
    brings: ['Pagination'],
  },

  // multi-topic: every rule the message calls for must come up
  {
    kind: 'multi-topic',
    message: 'add a POST /orders endpoint that returns proper errors and logs failures',
    brings: ['API error responses', 'Logging conventions'],
  },
  {
    kind: 'multi-topic',
    message: 'build the login endpoint and add a table for the sessions',
    brings: ['Authentication standards', 'Database migrations'],
  },
  {
    kind: 'multi-topic',
    message: 'write tests for the new password reset flow',
    brings: ['Writing tests', 'Authentication standards'],
  },

  // unrelated: not about the work at all, so no rule applies
  { kind: 'unrelated', message: 'what time is it in Tokyo', brings: [] },
  { kind: 'unrelated', message: 'tell me a joke about cats', brings: [] },
  { kind: 'unrelated', message: "what's the capital of Australia", brings: [] },
  { kind: 'unrelated', message: 'thanks, that looks good', brings: [] },

  // hard negatives: technical, and close to the vocabulary of some rule, but covered by none
  {
    kind: 'hard negative',
    message: 'explain how a B-tree index works',
    brings: [],
    tolerated: ['Code review checklist', 'Database migrations', 'Pagination'],
  },
  { kind: 'hard negative', message: "what's the difference between TCP and UDP", brings: [] },
  {
    kind: 'hard negative',
    message: 'how does the JavaScript event loop work',
    brings: [],
    tolerated: ['Logging conventions', 'Pagination', 'Writing tests'],
  },
  {
    kind: 'hard negative',
    message: 'refactor this function to use early returns',
    brings: [],
    tolerated: ['Pagination', 'Database migrations', 'Code review checklist'],
  },
  {
    kind: 'hard negative',
    message: 'why is my Python list comprehension slow',
    brings: [],
    tolerated: ['Pagination'],
  },
  { kind: 'hard negative', message: 'rename the variable x to count', brings: [] },
];

// A rule far past the model's 512 tokens whose only mention of its subject is in the last
// paragraph: a match on it proves the tail was embedded, not just the head.
export const longRule: FixtureRule = {
  name: 'Release checklist',
  description: 'Applies when preparing a release',
  content: [
    ...Array.from(
      { length: 40 },
      (_, i) =>
        `Step ${i + 1}: confirm that the build for the checkpoint number ${i + 1} is archived, that its notes are filed with the team, and that nobody has pending work against it before moving on to the next step.`,
    ),
    'Finally, the lighthouse keeper rotates the beacon lamp and logs the tide tables for the harbour.',
  ].join('\n\n'),
};

export const longRuleMessage = 'who rotates the beacon lamp and where are the tide tables logged';
