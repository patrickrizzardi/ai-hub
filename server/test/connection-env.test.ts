import { afterEach, beforeEach, expect, test } from 'bun:test';
import { applyConnectionEnv } from './connection-env';

const NAMES = [
  'DB_ADMIN_USER',
  'DB_ADMIN_PASSWORD',
  'REDIS_URL',
  'POSTGRES_USER',
  'POSTGRES_PASSWORD',
  'DRAGONFLY_URL',
] as const;
const before = new Map<string, string | undefined>();

beforeEach(() => {
  for (const name of NAMES) before.set(name, Bun.env[name]);
});
afterEach(() => {
  for (const name of NAMES) {
    const value = before.get(name);
    if (value === undefined) delete Bun.env[name];
    else Bun.env[name] = value;
  }
});

// Catches (High tier, connection settings): a sandbox's non-superuser POSTGRES_USER staying in
// force, so scratch databases are made as one role and swept as another, and a missing variable
// that falls back to a default instead of naming itself.
test('the connection comes from the hub-given variables and a missing one is named', () => {
  Bun.env['POSTGRES_USER'] = 'project_role';
  Bun.env['DB_ADMIN_USER'] = 'postgres';
  Bun.env['DB_ADMIN_PASSWORD'] = 'admin-secret';
  Bun.env['REDIS_URL'] = 'redis://:pw@cache:6379';
  applyConnectionEnv();
  expect([
    Bun.env['POSTGRES_USER'],
    Bun.env['POSTGRES_PASSWORD'],
    Bun.env['DRAGONFLY_URL'],
  ]).toEqual(['postgres', 'admin-secret', 'redis://:pw@cache:6379']);

  delete Bun.env['DB_ADMIN_PASSWORD'];
  Bun.env['REDIS_URL'] = '';
  expect(() => applyConnectionEnv()).toThrow(/DB_ADMIN_PASSWORD.*REDIS_URL/);
});
