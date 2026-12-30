import { describe, expect, test } from 'bun:test';
import { listedEntryFor, parseHostEntry } from './hostEntry';

describe('parseHostEntry', () => {
  test.each([
    ['dev.talodeals.com', 'dev.talodeals.com', 443],
    ['  DEV.talodeals.com  ', 'dev.talodeals.com', 443],
    ['dev.talodeals.com:8443', 'dev.talodeals.com', 8443],
    ['https://dev.talodeals.com/a/b?c=d#e', 'dev.talodeals.com', 443],
    ['https://dev.talodeals.com:444/', 'dev.talodeals.com', 444],
    ['*.talodeals.com', '*.talodeals.com', 443],
    ['*.dev.talodeals.com:8443', '*.dev.talodeals.com', 8443],
    ['*.example.co.uk', '*.example.co.uk', 443],
    ['dev.talodeals.com.', 'dev.talodeals.com', 443],
    ['https://DEV.talodeals.com.:8443/', 'dev.talodeals.com', 8443],
    ['*.talodeals.com.', '*.talodeals.com', 443],
  ])('High: accepts %s', (text, host, port) => {
    expect(parseHostEntry(text)).toEqual({ ok: true, entry: { host, port } });
  });

  test.each([
    'http://dev.talodeals.com',
    'ftp://dev.talodeals.com',
    'user:pw@dev.talodeals.com',
    'https://user@dev.talodeals.com',
    '/just/a/path',
    'dev.talodeals.com/path',
    '127.0.0.1',
    '0x7f.1',
    '2130706433',
    '[::1]',
    '10.0.0.1:8443',
    'localhost',
    'intranet',
    'dev.localhost',
    'dev.talodeals.com:0',
    'dev.talodeals.com:70000',
    '*',
    '*.',
    '**.talodeals.com',
    'dev.*.talodeals.com',
    'dev*.talodeals.com',
    '*dev.talodeals.com',
    '*.com',
    '*.co.uk',
    '*.github.io',
    '*.127.0.0.1',
    '*.localhost',
    'dev.talodeals.com..',
    '*.com.',
    '.',
    '',
  ])('High: refuses %p with a reason', (text) => {
    const parsed = parseHostEntry(text);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reason.length).toBeGreaterThan(0);
  });
});

describe('listedEntryFor', () => {
  const entries = [
    { host: '*.example.com', port: 443 },
    { host: 'dev.talodeals.com', port: 443 },
    { host: 'api.talodeals.com', port: 8443 },
  ];

  test.each([
    ['example.com', 443, true],
    ['www.example.com', 443, true],
    ['a.b.c.example.com', 443, true],
    ['WWW.Example.com.', 443, true],
    ['evilexample.com', 443, false],
    ['example.com.evil.test', 443, false],
    ['xexample.com', 443, false],
    ['example.com', 8443, false],
    ['dev.talodeals.com', 443, true],
    ['x.dev.talodeals.com', 443, false],
    ['talodeals.com', 443, false],
    ['api.talodeals.com', 443, false],
    ['api.talodeals.com', 8443, true],
  ])('High: %s on port %d is listed: %p', (host, port, listed) => {
    expect(listedEntryFor(entries, host, port) !== null).toBe(listed);
  });

  test('High: an empty list lists nothing', () => {
    expect(listedEntryFor([], 'example.com', 443)).toBeNull();
  });
});
