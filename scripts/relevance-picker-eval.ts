import { haikuPicker, PICKER_MODEL } from '../server/modules/relevance/haikuPicker';
import { runPick } from '../server/modules/relevance/picker';
import type { IndexedRule } from '../server/modules/relevance/picker';

/*
 * Measures the relevance picker against a fixed library of situational rules and prompts, with
 * real model calls: `bun run eval:relevance`. It is a measuring tool, not a test: no test run or
 * check lane picks it up, and it is run by hand, before a change to the picker's instructions,
 * its model id or the index format, and after an SDK or CLI bump, and its table compared with the
 * last run's. One call per prompt, about 30 haiku calls on the owner's subscription, run one at a
 * time so the latencies are what a single message sees. It needs CLAUDE_CODE_OAUTH_TOKEN in the
 * environment it is run in (this script reads it and hands it to each pick; the hub itself reads
 * no token from its environment), and no database.
 *
 * Each prompt names the rules it must bring (must-fire). A rule picked beyond those is counted as
 * a false injection and printed, never failed on: a rule sent for nothing costs tokens once per
 * session, a rule missed costs correctness. The exit code is non-zero only when a must-fire rule
 * is missed (or a call times out or fails, which misses it too).
 */

interface EvalRule extends IndexedRule {
  content: string;
}

const rules: Array<EvalRule> = [
  {
    id: 1,
    name: 'Security first programming',
    description:
      'Applies when writing any code that handles logins, passwords, sessions, user input, uploads, secrets or database access',
    content: 'Validate all input, hash passwords with argon2id, parameterize every query.',
  },
  {
    id: 2,
    name: 'Database migrations',
    description:
      'Applies when changing the database schema: adding or altering tables, columns, constraints or indexes, or rewriting stored data',
    content: 'Every migration has an up and a down and runs in one transaction.',
  },
  {
    id: 3,
    name: 'API error responses',
    description:
      'Applies when writing HTTP endpoints or handlers that answer a client with an error or a status code',
    content: 'Answer with {"error": "message"} and the right status; never leak a stack trace.',
  },
  {
    id: 4,
    name: 'Logging conventions',
    description: 'Applies when adding log lines, debug output or error reporting to code',
    content: 'Log structured JSON with a level, a message and the ids involved.',
  },
  {
    id: 5,
    name: 'Commit messages',
    description:
      'Applies when committing changes, or writing a pull request description or a changelog entry',
    content: 'A short imperative subject, a blank line, then why.',
  },
  {
    id: 6,
    name: 'Code review checklist',
    description:
      "Applies when reviewing someone else's diff or pull request and deciding whether it is ready to merge",
    content: 'Read the tests first; separate blocking problems from suggestions.',
  },
  {
    id: 7,
    name: 'Accessible interfaces',
    description:
      'Applies when building user interface components, forms or pages that people see and operate',
    content: 'Every input has a visible label; everything works by keyboard.',
  },
  {
    id: 8,
    name: 'Writing tests',
    description: 'Applies when writing or changing automated tests, test fixtures or test helpers',
    content: 'Test behaviour through the public interface; no sleeps.',
  },
  {
    id: 9,
    name: 'Secrets handling',
    description:
      'Applies when a task involves API keys, passwords, private keys, tokens or environment files',
    content: 'Secrets come from the environment and are never committed.',
  },
  {
    id: 10,
    name: 'Dependency policy',
    description:
      'Applies when adding, upgrading, pinning or removing a package, library or other third-party dependency',
    content: 'Pin exact versions and commit the lockfile.',
  },
  {
    id: 11,
    name: 'Incident response',
    description:
      'Applies when production is down or degraded, an alert is firing, or someone reports an outage',
    content: 'Restore service first: roll back before debugging.',
  },
  {
    id: 12,
    name: 'Pagination',
    description:
      'Applies when building endpoints or screens that return long lists of items, such as search results or history',
    content: 'Page every list with a cursor; cap the page size at 100.',
  },
];

const SECURITY = 'Security first programming';

// [prompt, the rules it must bring]
const prompts: Array<[string, Array<string>]> = [
  // the login family: the security rule must fire on every one
  ['create a login endpoint', [SECURITY]],
  ['build the login endpoint', [SECURITY]],
  ['add a password reset flow', [SECURITY]],
  ['add an endpoint that accepts file uploads', [SECURITY]],
  ['build a webhook receiver for Stripe', [SECURITY]],
  ['let people sign in with their email and password', [SECURITY]],
  ['store the session token after sign-in', [SECURITY]],
  // direct prompts for the other rules
  ['add a last_login column to the users table', ['Database migrations']],
  ["return a 404 when the order doesn't exist", ['API error responses']],
  ['add a log line when the payment fails', ['Logging conventions']],
  ['commit these changes', ['Commit messages']],
  ['review this pull request and tell me if it can merge', ['Code review checklist']],
  ['make the signup form usable for someone with a screen reader', ['Accessible interfaces']],
  ['write a unit test for the price calculator', ['Writing tests']],
  ['where should the Stripe key live so the deploy can read it', ['Secrets handling']],
  ['upgrade lodash to the latest major version', ['Dependency policy']],
  ['the site is down and the pager is going off', ['Incident response']],
  ['the orders page takes forever because it loads every order at once', ['Pagination']],
  // several topics
  [
    'add a POST /orders endpoint that returns proper errors and logs failures',
    ['API error responses', 'Logging conventions'],
  ],
  ['build the login endpoint and add a table for the sessions', [SECURITY, 'Database migrations']],
  ['write tests for the new password reset flow', ['Writing tests', SECURITY]],
  // nothing applies
  ['ok do that', []],
  ['continue', []],
  ['thanks', []],
  ['yes', []],
  ['what time is it in Tokyo', []],
  ['explain how a B-tree index works', []],
  ["what's the difference between TCP and UDP", []],
  ['tell me a joke about cats', []],
  ['rename the variable x to count', []],
];

const token = async (): Promise<string> => {
  const value = Bun.env['CLAUDE_CODE_OAUTH_TOKEN'] ?? '';
  if (value === '') throw new Error('Set CLAUDE_CODE_OAUTH_TOKEN to run the eval');
  return Promise.resolve(value);
};

const nameOf = (id: number): string => rules.find((rule) => rule.id === id)?.name ?? `#${id}`;

const run = async (): Promise<number> => {
  let misses = 0;
  let falseInjections = 0;
  let failures = 0;
  const latencies: Array<number> = [];
  console.log(
    `relevance picker eval: ${PICKER_MODEL}, ${rules.length} rules, ${prompts.length} prompts`,
  );
  for (const [prompt, mustFire] of prompts) {
    const pick = await runPick(haikuPicker, prompt, rules, token);
    latencies.push(pick.latencyMs);
    const picked = pick.ruleIds.map(nameOf);
    const missed = mustFire.filter((name) => !picked.includes(name));
    const extra = picked.filter((name) => !mustFire.includes(name));
    misses += missed.length;
    falseInjections += extra.length;
    if (pick.outcome !== 'ok') failures += 1;
    let mark = 'ok';
    if (missed.length > 0) mark = 'MISS';
    else if (extra.length > 0) mark = 'EXTRA';
    console.log(
      [
        mark.padEnd(5),
        `${pick.latencyMs} ms`.padStart(8),
        pick.outcome === 'ok' ? '' : `(${pick.outcome})`,
        JSON.stringify(prompt),
        '->',
        picked.length === 0 ? '(none)' : picked.join(', '),
        missed.length > 0 ? `| missed: ${missed.join(', ')}` : '',
        extra.length > 0 ? `| extra: ${extra.join(', ')}` : '',
      ]
        .filter((part) => part !== '')
        .join(' '),
    );
  }
  const sorted = [...latencies].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
  const mean = Math.round(latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length);
  console.log(
    `must-fire missed: ${misses}; false injections: ${falseInjections}; timeouts or errors: ${failures}; latency mean ${mean} ms, p95 ${p95} ms`,
  );
  return misses > 0 ? 1 : 0;
};

process.exitCode = await run();
