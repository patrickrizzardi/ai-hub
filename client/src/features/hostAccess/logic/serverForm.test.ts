import { expect, test } from 'bun:test';

import type { ServerDraft } from './serverForm';
import { emptyServerDraft, keyProblem, serverBody, serverProblems } from './serverForm';

const valid: ServerDraft = {
  ...emptyServerDraft,
  name: 'web-2',
  host: 'Web2.example.net',
  sshUser: 'deploy',
};

// Bug: a public key is sent as the private key, or a real one is refused. Tier: High (validator of untrusted input).
test.each<[string, string | null]>([
  ['', null],
  ['   \n', null],
  ['-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbn…\n-----END OPENSSH PRIVATE KEY-----', null],
  [
    'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK deploy@laptop',
    'This is a public key (.pub). Paste the private key, the one that starts with "-----BEGIN".',
  ],
  [
    'ecdsa-sha2-nistp256 AAAAE2Vj deploy@laptop',
    'This is a public key (.pub). Paste the private key, the one that starts with "-----BEGIN".',
  ],
  [
    'hello',
    'This is not a private key. Paste the private key, the one that starts with "-----BEGIN".',
  ],
])('keyProblem(%p)', (text, expected) => {
  expect(keyProblem(text)).toBe(expected);
});

// Bug: the dialog accepts an address or user the hub refuses, so the error shows only after a round trip. Tier: High (validator).
test('a valid draft has no problems and its body is what the hub parses', () => {
  expect(serverProblems(valid)).toEqual({});
  expect(serverBody({ ...valid, name: ' web-2 ', port: ' 2222 ' })).toEqual({
    name: 'web-2',
    host: 'web2.example.net',
    port: 2222,
    sshUser: 'deploy',
  });
});

test('names every failing field at once, in the hub’s words', () => {
  const problems = serverProblems({
    ...emptyServerDraft,
    name: '',
    host: '127.1',
    port: '220000',
    sshUser: 'Root',
    privateKey: 'ssh-rsa AAAA user@host',
  });
  expect(Object.keys(problems).sort()).toEqual(['host', 'name', 'port', 'privateKey', 'sshUser']);
  expect(problems.port).toBe('Must be from 1 to 65535');
  expect(problems.name).toBe('Must not be empty');
});

test('a port that is not a whole number is named, not read as a number', () => {
  expect(serverProblems({ ...valid, port: '22x' }).port).toBe(
    'Must be a whole number from 1 to 65535',
  );
  expect(serverProblems({ ...valid, port: '' }).port).toBe(
    'Must be a whole number from 1 to 65535',
  );
});
