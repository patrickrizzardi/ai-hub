import { describe, expect, test } from 'bun:test';
import { createRedactor, REDACT_MIN_LENGTH } from './redact';

/*
 * The scrubbing pass (redact.ts), with no database: High tier (secrets reaching a transcript, a
 * client or a log). Four units, the text and object pass, the length floor, the stream pass and the
 * cut, each with its edge cases as a table; each row names the bug it catches.
 */

const API_KEY = 'sk-live-0123456789abcdef';
const PEM = '-----BEGIN KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END KEY-----\n';
const redactor = createRedactor([
  { label: 'STAGING_API_KEY', value: API_KEY },
  { label: 'DEPLOY_KEY', value: PEM },
  { label: 'GitHub token', value: 'ghp_abcdefghijklmnop' },
  // contains API_KEY: the longer value must win where both match
  { label: 'API_URL', value: `https://user:${API_KEY}@api.test` },
  { label: 'PORT', value: '8080' },
]);

describe('scrubbing a text', () => {
  test.each([
    // the whole text is the value: replaced, never echoed beside its name
    ['the exact value', API_KEY, '[secret: STAGING_API_KEY]'],
    // a value inside a command line or a sentence is still found
    [
      'a value inside a longer string',
      `curl -H "Authorization: Bearer ${API_KEY}" https://x`,
      'curl -H "Authorization: Bearer [secret: STAGING_API_KEY]" https://x',
    ],
    // one value scrubbed and the next one left in place
    [
      'several secrets in one text',
      `git push https://ghp_abcdefghijklmnop@github.com && echo ${API_KEY}`,
      'git push https://[secret: GitHub token]@github.com && echo [secret: STAGING_API_KEY]',
    ],
    // the shorter value replaced inside the longer, leaving the rest of the longer one behind
    [
      'a value that contains another',
      `export URL=https://user:${API_KEY}@api.test`,
      'export URL=[secret: API_URL]',
    ],
    // a key file printed whole, its last line break lost on the way
    ['a multi-line value', `key:\n${PEM.trim()}\ndone`, 'key:\n[secret: DEPLOY_KEY]\ndone'],
    // the same key with Windows line ends, as a tool on another system prints it
    [
      'a multi-line value with CRLF line ends',
      PEM.trim().replaceAll('\n', '\r\n'),
      '[secret: DEPLOY_KEY]',
    ],
    // a key printed line by line (a pager, an agent printing it in pieces, a wrapping log): no whole
    // value matches, yet every line of the body is the secret's own
    [
      'a multi-line value printed line by line',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
      '[secret: DEPLOY_KEY]',
    ],
    [
      'one line of a multi-line value among other output',
      'out: MIIEvQIBADANBgkqhkiG9w0BAQEFAASC (fingerprint above)',
      'out: [secret: DEPLOY_KEY] (fingerprint above)',
    ],
    // the BEGIN and END lines name the file, not the key: scrubbing them would wreck every text that
    // mentions a key file
    ['a PEM boundary line of a multi-line value', '-----BEGIN KEY-----', '-----BEGIN KEY-----'],
    // a value under the length floor wrecking ordinary text (every 8080 in a log)
    ['a value under the length floor', 'listening on 8080', 'listening on 8080'],
  ])('%s', (_case, input, expected) => {
    expect(redactor.text(input)).toBe(expected);
  });

  // Bug caught: a value inside a tool result's nested blocks (or an array of them) stored as it is;
  // an object with nothing to scrub copied anyway, or changed in place, which would rewrite the
  // CLI's own message under it.
  test('reaches every string in a tool result, and leaves clean input untouched', () => {
    const result = {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', content: [{ type: 'text', text: `env: ${API_KEY}` }] }],
      },
    };
    const before = JSON.stringify(result);
    expect(JSON.stringify(redactor.value(result))).toBe(
      before.replace(API_KEY, '[secret: STAGING_API_KEY]'),
    );
    expect(JSON.stringify(result)).toBe(before);
    const clean = { type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } };
    expect(redactor.value(clean)).toBe(clean);
    expect(REDACT_MIN_LENGTH).toBe(8);
  });
});

describe('the length floor', () => {
  // Bug caught: the floor moved (a 7-character value scrubbed out of every log, or an 8-character
  // token left in place), or measured before trimming, so a short value padded with spaces is
  // scrubbed, or a value saved with a leading space never matches the text it appears in.
  test.each([
    ['a 7-character value is kept', 'abcdefg', 'key abcdefg here', 'key abcdefg here'],
    ['an 8-character value is scrubbed', 'abcdefgh', 'key abcdefgh here', 'key [secret: V] here'],
    ['a value under 8 only after trimming is kept', '  abcdefg \n', 'key abcdefg', 'key abcdefg'],
    ['leading whitespace is trimmed off', '\t abcdefgh', 'key abcdefgh', 'key [secret: V]'],
  ])('%s', (_case, value, input, expected) => {
    expect(createRedactor([{ label: 'V', value }]).text(input)).toBe(expected);
  });
});

describe('scrubbing a stream', () => {
  const streamed = (chunks: Array<string>): Array<string> => {
    const stream = redactor.stream();
    return [...chunks.map((chunk) => stream.push(chunk)), stream.flush()];
  };

  test.each([
    // a value split across two deltas: neither half may go out
    [
      'a value split across chunks',
      ['token is sk-live-0123', '456789abcdef, done'],
      ['token is ', '[secret: STAGING_API_KEY], done', ''],
    ],
    // the start of a value that never completes is held only until it cannot be one, then sent
    // as it was, so no text is lost
    ['a held start that is no value', ['run sk-live', '-zzz now'], ['run ', 'sk-live-zzz now', '']],
    // a block that ends on the start of a value: the held text goes out at the end
    ['a block ending on a held start', ['ends with sk-li'], ['ends with ', 'sk-li']],
    // nothing that could start a value is held at all, so live text is not delayed
    ['plain text', ['hello ', 'world'], ['hello ', 'world', '']],
  ])('%s', (_case, chunks, expected) => {
    expect(streamed(chunks)).toEqual(expected);
    expect(streamed(chunks).join('')).not.toContain(API_KEY);
  });

  // Bug caught: a value that is the start of a longer one sent scrubbed as the shorter as soon as
  // it is whole, so the rest of the longer value streams out after its marker; or a whole value
  // that runs across the held start of another sent in part.
  const short = { label: 'SHORT', value: 'abcdefgh' };
  const nested = createRedactor([short, { label: 'LONG', value: 'abcdefghijkl' }]);
  const overlapping = createRedactor([short, { label: 'TAIL', value: 'ghijklmnop' }]);
  test.each([
    [
      'the longer value, split after the shorter',
      nested,
      ['x abcdefgh', 'ijkl y'],
      'x [secret: LONG] y',
    ],
    ['the shorter value alone', nested, ['x abcdefgh', ' y'], 'x [secret: SHORT] y'],
    ['the shorter value at the very end', nested, ['x abcdefgh'], 'x [secret: SHORT]'],
    [
      'a whole value across the held start of another',
      overlapping,
      ['x abcdefghij', 'q'],
      'x [secret: SHORT]ijq',
    ],
  ])('%s', (_case, redactor, chunks, expected) => {
    const stream = redactor.stream();
    const sent = [...chunks.map((chunk) => stream.push(chunk)), stream.flush()];
    expect(sent.join('')).toBe(expected);
    for (const part of sent) expect(part).not.toMatch(/ijkl|abcdef/);
  });
});

describe('cutting a text short', () => {
  const key = { label: 'K', value: 'sk-0123456789' };
  const one = createRedactor([key]);
  // a longer value sets how far past the cut the window reaches
  const two = createRedactor([key, { label: 'L', value: 'z'.repeat(36) }]);
  // Bug caught: a text cut before it is scrubbed, so a value the cut splits no longer matches and
  // its first part goes out; a value just past the cut kept in part; the start of a value at the
  // window's edge shown once an earlier value's shorter marker pulls it inside the cut; a short
  // text cut differently; and the reload, which hands over only max + reach + 1 characters,
  // cutting differently from the live event, which has the whole text.
  test.each([
    [
      'a value across the cut',
      one,
      `${'a'.repeat(16)}sk-0123456789 rest`,
      20,
      `${'a'.repeat(16)}[sec`,
    ],
    ['a value just past the cut', one, `${'a'.repeat(20)}sk-0123456789`, 20, 'a'.repeat(20)],
    [
      'the start of a value at the edge of the window',
      two,
      `sk-0123456789${'a'.repeat(18)}${'z'.repeat(36)}${'b'.repeat(10)}`,
      30,
      `[secret: K]${'a'.repeat(18)}`,
    ],
    ['a text shorter than the cut', one, 'echo sk-0123456789', 20, 'echo [secret: K]'],
  ])('%s', (_case, redactor, input, max, expected) => {
    expect(redactor.cut(input, max)).toBe(expected);
    expect(redactor.cut(input.slice(0, max + redactor.reach + 1), max)).toBe(expected);
  });
});
