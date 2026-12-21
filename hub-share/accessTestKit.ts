import { createSign, generateKeyPairSync } from 'node:crypto';
import type { KeyObject } from 'node:crypto';

export const TEAM_DOMAIN = 'team.example.test';
export const AUDIENCE = 'audience-tag-1';

export interface SigningKey {
  keyId: string;
  privateKey: KeyObject;
  jwk: Record<string, unknown>;
}

export const newSigningKey = (keyId: string): SigningKey => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { keyId, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid: keyId } };
};

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

export const signToken = (
  key: SigningKey,
  claims: Record<string, unknown>,
  header: Record<string, unknown> = {},
): string => {
  const unsigned = `${encode({ alg: 'RS256', kid: key.keyId, ...header })}.${encode(claims)}`;
  const signature = createSign('sha256')
    .update(unsigned)
    .sign(key.privateKey)
    .toString('base64url');
  return `${unsigned}.${signature}`;
};

export const validClaims = (
  email: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  iss: `https://${TEAM_DOMAIN}`,
  aud: [AUDIENCE],
  email,
  exp: Math.floor(Date.now() / 1000) + 600,
  ...overrides,
});

export interface CertsServer {
  url: string;
  requests: () => number;
  setKeys: (keys: Array<SigningKey>) => void;
  setBroken: (broken: boolean) => void;
  stop: () => void;
}

export const startCertsServer = (initial: Array<SigningKey>): CertsServer => {
  let keys = initial;
  let broken = false;
  let requests = 0;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => {
      requests += 1;
      return broken
        ? new Response('down', { status: 503 })
        : Response.json({ keys: keys.map((key) => key.jwk) });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/cdn-cgi/access/certs`,
    requests: () => requests,
    setKeys: (next) => {
      keys = next;
    },
    setBroken: (next) => {
      broken = next;
    },
    stop: () => {
      server
        .stop(true)
        .catch((error: unknown) => console.error('Stopping the certs server failed', error));
    },
  };
};
