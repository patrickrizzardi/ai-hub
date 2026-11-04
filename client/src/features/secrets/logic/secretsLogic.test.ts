import { afterAll, beforeAll, expect, test } from 'bun:test';

import { parseEnvFile } from './envFile';
import { envNameFrom, friendlyNameFrom } from './envName';
import type { ExpiryFlag } from './expiry';
import { expiryFlag, expiryText } from './expiry';
import { expiryDay, expiryInputValue, expiryIso } from './format';
import type { ImportStatus } from './importRows';
import { classifyImport, importCapProblem } from './importRows';

// Bug: the parser drops or mangles a variable a real .env file holds (a quoted value keeps its
// quotes, an SSH key loses its line breaks, an inline comment becomes part of the value, `export`
// sticks to the name), or reads a comment or a broken line as a variable. Tier: High (a parser of
// untrusted input whose output is stored as a secret).
test.each<[string, string, ReadonlyArray<[string, string]>, ReadonlyArray<number>]>([
  ['empty text', '', [], []],
  ['comments and blank lines', '# a comment\n\n   # indented\n', [], []],
  ['a plain pair, trimmed', 'NPM_TOKEN= npm_abc  ', [['NPM_TOKEN', 'npm_abc']], []],
  ['export and spaces round =', 'export  API_KEY = k1', [['API_KEY', 'k1']], []],
  ['an inline comment after a space', 'LOG_LEVEL=debug # noisy', [['LOG_LEVEL', 'debug']], []],
  ['a # with no space before it stays', 'URL=http://x/#a', [['URL', 'http://x/#a']], []],
  ['an empty value', 'SENTRY_DSN=', [['SENTRY_DSN', '']], []],
  ['a value holding =', 'DSN=a=b=c', [['DSN', 'a=b=c']], []],
  ['double quotes, escapes read', 'K="a\\nb \\"q\\""', [['K', 'a\nb "q"']], []],
  ['single quotes, nothing escaped', "K='a\\nb # c'", [['K', 'a\\nb # c']], []],
  [
    'a double-quoted value over several lines',
    'KEY="-----BEGIN\nline\n-----END"\nNEXT=1',
    [
      ['KEY', '-----BEGIN\nline\n-----END'],
      ['NEXT', '1'],
    ],
    [],
  ],
  [
    'CRLF line ends',
    'A=1\r\nB=2\r\n',
    [
      ['A', '1'],
      ['B', '2'],
    ],
    [],
  ],
  [
    'a line with no =',
    'A=1\nnot a pair\nB=2',
    [
      ['A', '1'],
      ['B', '2'],
    ],
    [2],
  ],
  ['a quote never closed', 'A="open\nB=2', [['B', '2']], [1]],
  ['a value with no name', '=value', [], [1]],
  // read as a variable here; the preview refuses its name (classifyImport: 1BAD)
  ['a name starting with a digit', '1BAD=x', [['1BAD', 'x']], []],
  [
    'a name twice keeps the last value',
    'A=1\nB=2\nA=3',
    [
      ['A', '3'],
      ['B', '2'],
    ],
    [],
  ],
])('parseEnvFile: %s', (_label, text, expected, unreadable) => {
  const parsed = parseEnvFile(text);
  expect(parsed.variables.map((variable) => [variable.envName, variable.value])).toEqual(
    expected.map(([name, value]) => [name, value]),
  );
  expect(parsed.unreadable).toEqual([...unreadable]);
});

// Bug: the suggested variable name is one the hub refuses (lowercase, a leading digit, stray or
// doubled underscores, an accent), so the owner's first Save fails. Tier: High (a pure mapping
// whose output the server validates).
test.each<[string, string]>([
  ['Stripe test key', 'STRIPE_TEST_KEY'],
  ['  staging   API key ', 'STAGING_API_KEY'],
  ['Deploy key (prod)', 'DEPLOY_KEY_PROD'],
  ['2FA secret', '_2FA_SECRET'],
  ['Clé été', 'CLE_ETE'],
  ['---', ''],
  ['', ''],
  // the 128-character cap, and the underscore it can leave at the cut, trimmed
  ['a'.repeat(200), 'A'.repeat(128)],
  [`${'a'.repeat(127)} b`, 'A'.repeat(127)],
])('envNameFrom(%p) is %p', (friendly, envName) => {
  expect(envNameFrom(friendly)).toBe(envName);
});

// Bug: an imported variable gets a name that is empty or shouts in capitals. Tier: High (a pure mapping).
test.each<[string, string]>([
  ['STRIPE_TEST_KEY', 'Stripe test key'],
  ['LOG_LEVEL', 'Log level'],
  ['TOKEN', 'Token'],
  ['__X__', 'X'],
])('friendlyNameFrom(%p) is %p', (envName, friendly) => {
  expect(friendlyNameFrom(envName)).toBe(friendly);
});

// Bug: the 30-day flag fires a day early or late, a secret due today reads as fine, or one past
// its date reads as expiring. Tier: High (the boundary of the flag the page counts and colours).
test.each<[number | null, 'saved' | 'expired', ExpiryFlag['state'], string | null]>([
  [null, 'saved', 'none', null],
  [31, 'saved', 'later', null],
  [30, 'saved', 'soon', 'Expires in 30 days'],
  [1, 'saved', 'soon', 'Expires in 1 day'],
  [0, 'saved', 'expired', 'Expired'],
  [-4, 'saved', 'expired', 'Expired'],
  [12, 'expired', 'expired', 'Expired'],
])('expiryFlag(%p days, %p) is %p', (days, status, state, text) => {
  const flag = expiryFlag({ expiresInDays: days, status });
  expect(flag.state).toBe(state);
  expect(expiryText(flag)).toBe(text);
});

// Bug: the preview ticks a variable the hub will refuse or should not get (a reserved name, an
// empty value, a lowercase name, a port), or marks a name the project already holds as new so the
// import sends `create` and the hub rejects it. Tier: High (decides what is sent).
test.each<[string, string, ImportStatus, boolean, boolean]>([
  ['STRIPE_TEST_KEY', 'sk_test', 'new', true, true],
  ['NPM_TOKEN', 'npm_x', 'replace', true, true],
  ['PORT', '4000', 'server', true, false],
  ['API_PORT', '8080', 'server', true, false],
  ['DB_HOST', 'localhost', 'server', true, false],
  ['SENTRY_DSN', '', 'empty', false, false],
  ['BLANK', '   ', 'empty', false, false],
  ['PATH', '/bin', 'reserved', false, false],
  ['ANTHROPIC_BASE_URL', 'http://x', 'reserved', false, false],
  ['lower_case', 'x', 'invalid', false, false],
  ['BIG', 'x'.repeat(32_769), 'invalid', false, false],
  // the limit is 32768 bytes, not characters
  ['EXACT', 'x'.repeat(32_768), 'new', true, true],
  ['MULTIBYTE_FITS', 'é'.repeat(16_384), 'new', true, true],
  ['MULTIBYTE_OVER', 'é'.repeat(16_385), 'invalid', false, false],
  ['HAS_NUL', 'a\0b', 'invalid', false, false],
  ['HOST', 'localhost', 'server', true, false],
  ['HOSTNAME', 'box', 'server', true, false],
  // a name the project holds is a replace even when it looks like a port
  ['DB_PORT', '5432', 'replace', true, true],
])('classifyImport: %s', (envName, value, status, importable, ticked) => {
  const [result] = classifyImport(
    [{ envName, value, line: 1 }],
    [
      { envName: 'NPM_TOKEN', name: 'Package registry token' },
      { envName: 'DB_PORT', name: 'Database port' },
    ],
  );
  expect(result).toMatchObject({ status, importable, ticked });
  expect(result?.reason === null).toBe(status === 'new' || status === 'replace');
});

// Bug: the import button stays live for more variables than one import takes, so the hub refuses
// the whole request. Tier: High (a boundary of what is sent).
test.each<[number, boolean]>([
  [0, false],
  [200, false],
  [201, true],
])('importCapProblem(%p ticked) says why: %p', (ticked, problem) => {
  expect(importCapProblem(ticked) !== null).toBe(problem);
});

// Bug: an expiry saved as midnight UTC shows, or is read back into the date input, as the day before
// for an owner west of Greenwich (or the day after east of it), so an unchanged Save moves it. The
// zone is set to one west of UTC, and the guard first proves the local day does differ. Tier: High
// (date arithmetic on a stored deadline).
const zone = process.env['TZ'];
beforeAll(() => {
  process.env['TZ'] = 'America/Los_Angeles';
});
afterAll(() => {
  if (zone === undefined) {
    delete process.env['TZ'];
  } else {
    process.env['TZ'] = zone;
  }
});
test.each<[string, string, string]>([
  ['2026-12-31', '2026-12-31T00:00:00Z', '31 Dec'],
  ['2027-01-01', '2027-01-01T00:00:00Z', '1 Jan'],
  ['2028-02-29', '2028-02-29T00:00:00Z', '29 Feb'],
])('the expiry helpers keep %s whatever the zone', (day, iso, label) => {
  // the day before in Los Angeles: the helpers must not read the local one
  expect(new Date(iso).getDate()).not.toBe(Number(day.slice(8)));
  expect(expiryIso(day)).toBe(iso);
  expect(expiryInputValue(iso)).toBe(day);
  expect(expiryDay(iso)).toBe(label);
});
