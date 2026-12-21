import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createAccessVerifier } from './access';
import {
  AUDIENCE,
  TEAM_DOMAIN,
  newSigningKey,
  signToken,
  startCertsServer,
  validClaims,
} from './accessTestKit';
import type { CertsServer } from './accessTestKit';

const signing = newSigningKey('key-1');
const stranger = newSigningKey('key-1');
let certs: CertsServer;

beforeAll(() => {
  certs = startCertsServer([signing]);
});

afterAll(() => {
  certs.stop();
});

const verifier = (): ReturnType<typeof createAccessVerifier> =>
  createAccessVerifier({ teamDomain: TEAM_DOMAIN, audience: AUDIENCE, certsUrl: certs.url });

const unsignedToken = (claims: Record<string, unknown>): string => {
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', kid: 'key-1' })}.${encode(claims)}.`;
};

describe('High: a forged or stale Access token opens an email share', () => {
  const refused: Array<[string, () => string | null]> = [
    ['no header', () => null],
    ['empty header', () => ''],
    ['not a JWT', () => 'abc'],
    ['alg none, no signature', () => unsignedToken(validClaims('a@b.co'))],
    [
      'HS256 header on an RS256 key',
      () => signToken(signing, validClaims('a@b.co'), { alg: 'HS256' }),
    ],
    ['signed by another key under the same kid', () => signToken(stranger, validClaims('a@b.co'))],
    ['unknown kid', () => signToken(newSigningKey('other-kid'), validClaims('a@b.co'))],
    [
      'expired',
      () =>
        signToken(signing, validClaims('a@b.co', { exp: Math.floor(Date.now() / 1000) - 3600 })),
    ],
    ['no exp', () => signToken(signing, validClaims('a@b.co', { exp: undefined }))],
    [
      'another audience',
      () => signToken(signing, validClaims('a@b.co', { aud: ['someone-else'] })),
    ],
    [
      'another issuer',
      () => signToken(signing, validClaims('a@b.co', { iss: 'https://evil.example.test' })),
    ],
    ['no email', () => signToken(signing, validClaims('a@b.co', { email: undefined }))],
    [
      'not valid yet',
      () =>
        signToken(signing, validClaims('a@b.co', { nbf: Math.floor(Date.now() / 1000) + 3600 })),
    ],
  ];

  test.each(refused)('refuses: %s', async (_name, token) => {
    const verdict = await verifier().verify(token());
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe('unauthenticated');
  });

  test('accepts a valid token and lowercases the email', async () => {
    const verdict = await verifier().verify(signToken(signing, validClaims('Ann@Example.CO')));
    expect(verdict).toEqual({ ok: true, email: 'ann@example.co' });
  });

  test('accepts an audience given as a plain string', async () => {
    const verdict = await verifier().verify(
      signToken(signing, validClaims('a@b.co', { aud: AUDIENCE })),
    );
    expect(verdict.ok).toBe(true);
  });
});

describe('Medium: the keys fetch', () => {
  test('keeps keys between requests and fetches again for a rotated-in kid', async () => {
    const rotating = startCertsServer([signing]);
    let clock = Date.now();
    const rotatingVerifier = createAccessVerifier({
      teamDomain: TEAM_DOMAIN,
      audience: AUDIENCE,
      certsUrl: rotating.url,
      now: () => clock,
    });
    expect((await rotatingVerifier.verify(signToken(signing, validClaims('a@b.co')))).ok).toBe(
      true,
    );
    expect((await rotatingVerifier.verify(signToken(signing, validClaims('a@b.co')))).ok).toBe(
      true,
    );
    expect(rotating.requests()).toBe(1);

    const rotated = newSigningKey('key-2');
    rotating.setKeys([signing, rotated]);
    clock += 61_000;
    expect((await rotatingVerifier.verify(signToken(rotated, validClaims('a@b.co')))).ok).toBe(
      true,
    );
    expect(rotating.requests()).toBe(2);
    rotating.stop();
  });

  test('answers unavailable, not unauthenticated, when the keys cannot be fetched', async () => {
    const down = startCertsServer([signing]);
    down.setBroken(true);
    const verdict = await createAccessVerifier({
      teamDomain: TEAM_DOMAIN,
      audience: AUDIENCE,
      certsUrl: down.url,
    }).verify(signToken(signing, validClaims('a@b.co')));
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe('unavailable');
    down.stop();
  });
});
