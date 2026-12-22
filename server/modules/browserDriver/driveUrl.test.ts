import { describe, expect, test } from 'bun:test';
import { checkDriveUrl } from './driveUrl';

const listed = [
  { host: 'dev.talodeals.com', port: 443 },
  { host: '*.example.com', port: 8443 },
];

describe('checkDriveUrl', () => {
  test.each([
    'http://localhost:3000/a?b=1',
    'http://127.0.0.1:3000/',
    'http://[::1]:3000/',
    'https://localhost:3000/',
  ])('High: keeps opening the sandbox app at %s with an empty or any list', (url) => {
    expect(checkDriveUrl(url, []).ok).toBe(true);
    expect(checkDriveUrl(url, listed).ok).toBe(true);
  });

  test.each([
    'https://dev.talodeals.com/',
    'https://dev.talodeals.com:443/x',
    'https://example.com:8443/',
    'https://deep.sub.example.com:8443/path',
  ])('High: opens the listed host %s over https', (url) => {
    expect(checkDriveUrl(url, listed).ok).toBe(true);
  });

  test.each([
    'https://dev.talodeals.com/',
    'https://example.com:8443/',
    'http://example.com/',
    'file:///etc/passwd',
    'data:text/html,hi',
    'javascript:alert(1)',
    'not a url',
  ])('High: with an empty list refuses %s', (url) => {
    expect(checkDriveUrl(url, []).ok).toBe(false);
  });

  test.each([
    ['an unlisted host', 'https://other.talodeals.com/'],
    ['a look-alike of a wildcard', 'https://evilexample.com:8443/'],
    ['a listed host on another port', 'https://dev.talodeals.com:8443/'],
    ['a listed host over http', 'http://dev.talodeals.com/'],
    ['a private address literal', 'https://10.0.0.1/'],
  ])('High: refuses %s', (_name, url) => {
    const checked = checkDriveUrl(url, listed);
    expect(checked.ok).toBe(false);
  });
});
