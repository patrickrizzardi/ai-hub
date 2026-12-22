import { describe, expect, test } from 'bun:test';
import { refusalOf } from '../github/client';
import { fencedText } from './errors';

const fence = (text: string): string => `⟦${text}⟧`;

const REASON_CASES: ReadonlyArray<readonly [string, number, string, string]> = [
  ["a word of the hub's text before the reason, on 401", 401, 'token', 'GitHub says: '],
  ["a word of the hub's text before the reason, on 403", 403, 'allowed', 'GitHub says: '],
  ["a word of the hub's text, on 404", 404, 'GitHub', 'GitHub says: '],
  ["a word of the hub's text, on any other refusal", 422, 'refused', 'HTTP 422): '],
  ["a single letter the hub's text has first, on 401", 401, 'o', 'GitHub says: '],
];

describe('High: GitHub words left outside the data markers when the reason repeats a word of the hub text', () => {
  test.each(REASON_CASES)('%s', (_name, status, reason, beforeReason) => {
    const error = refusalOf(status, new Headers(), { message: reason });
    const at = error.message.indexOf(beforeReason) + beforeReason.length;
    const expected = `${error.message.slice(0, at)}⟦${reason}⟧${error.message.slice(at + reason.length)}`;
    expect(error.message.slice(at, at + reason.length)).toBe(reason);
    expect(fencedText(error, fence)).toBe(expected);
  });
});
