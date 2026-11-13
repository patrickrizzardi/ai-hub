import { createHash } from 'node:crypto';

import { expect, test } from 'bun:test';

import type { ServerRow } from '../api/types';
import type { HostKeyState } from './serverState';
import { hostKeyFingerprint, hostKeyState } from './serverState';

const server = (change: Partial<ServerRow>): ServerRow => ({
  id: 1,
  name: 'web-1',
  host: 'web1.example.net',
  port: 22,
  sshUser: 'deploy',
  hasKey: true,
  keyFingerprint: 'SHA256:q8Xb1fKzT2wE',
  hostKey: null,
  hostKeyConfirmedAt: null,
  hostKeyChangedAt: null,
  riskAcknowledgedAt: null,
  loginUid: null,
  loginUidCheckedAt: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
  ...change,
});

// Bug: a server whose host key changed reads as confirmed, so the user is never asked to confirm it again. Tier: High (trust state).
test.each<[Partial<ServerRow>, HostKeyState]>([
  [{}, 'unconfirmed'],
  [{ hostKeyConfirmedAt: '2026-11-02T10:00:00.000Z' }, 'confirmed'],
  [{ hostKeyConfirmedAt: null, hostKeyChangedAt: '2026-11-03T10:00:00.000Z' }, 'changed'],
  [
    {
      hostKeyConfirmedAt: '2026-11-02T10:00:00.000Z',
      hostKeyChangedAt: '2026-11-03T10:00:00.000Z',
    },
    'changed',
  ],
  [{ hostKeyConfirmedAt: '2026-11-02T10:00:00.000Z', hostKeyChangedAt: null }, 'confirmed'],
])('hostKeyState(%p) is %s', (change, expected) => {
  expect(hostKeyState(server(change))).toBe(expected);
});

// Bug: the "confirmed before" fingerprint shown beside a changed key is not the one ssh-keygen prints. Tier: High (trust state).
test('a key line is fingerprinted the way ssh-keygen prints it', async () => {
  const blob = Buffer.from('not-a-real-key-but-bytes-to-hash');
  const line = `ssh-ed25519 ${blob.toString('base64')} root@host`;
  const expected = `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/u, '')}`;
  expect(await hostKeyFingerprint(line)).toBe(expected);
  expect(await hostKeyFingerprint('ssh-ed25519')).toBeNull();
  expect(await hostKeyFingerprint('ssh-ed25519 ***not-base64***')).toBeNull();
});
