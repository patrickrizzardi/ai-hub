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
  delete Bun.env['DRAGONFLY_URL'];
  applyConnectionEnv();
  expect([
    Bun.env['POSTGRES_USER'],
    Bun.env['POSTGRES_PASSWORD'],
    Bun.env['DRAGONFLY_URL'],
  ]).toEqual(['postgres', 'admin-secret', 'redis://:pw@cache:6379']);

  delete Bun.env['DB_ADMIN_PASSWORD'];
  delete Bun.env['DRAGONFLY_URL'];
  Bun.env['REDIS_URL'] = '';
  expect(() => applyConnectionEnv()).toThrow(/DB_ADMIN_PASSWORD.*REDIS_URL/);
});

// Catches (High tier): a run that has only the app's own DRAGONFLY_URL being refused, a
// DRAGONFLY_URL being replaced by REDIS_URL, or neither one being set going unnoticed.
test('the cache address comes from DRAGONFLY_URL when set, else REDIS_URL, else the run is refused', () => {
  Bun.env['DB_ADMIN_USER'] = 'postgres';
  Bun.env['DB_ADMIN_PASSWORD'] = 'admin-secret';
  Bun.env['REDIS_URL'] = 'redis://:pw@redis-side:6379';
  Bun.env['DRAGONFLY_URL'] = 'redis://:pw@dragonfly-side:6379';
  applyConnectionEnv();
  expect(Bun.env['DRAGONFLY_URL']).toBe('redis://:pw@dragonfly-side:6379');

  delete Bun.env['DRAGONFLY_URL'];
  applyConnectionEnv();
  expect(Bun.env['DRAGONFLY_URL']).toBe('redis://:pw@redis-side:6379');

  Bun.env['REDIS_URL'] = '';
  delete Bun.env['DRAGONFLY_URL'];
  expect(() => applyConnectionEnv()).toThrow(/REDIS_URL or DRAGONFLY_URL/);
});
