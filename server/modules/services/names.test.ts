import { describe, expect, test } from 'bun:test';
import { dragonfly } from './definitions/dragonfly';
import { mysql } from './definitions/mysql';
import { postgres } from './definitions/postgres';
import { databaseRefusal, envNameRefusal, sessionDatabase, slugOf, userOf } from './names';
import { allocateSandboxPorts, checkRoute } from './sandboxPorts';

/*
 * The names an attachment is made with (names.ts) and where a launch's services listen in the
 * sandbox (sandboxPorts.ts). High tier: a user named from anything but the project, a session
 * copy shared or renamed, a variable taking a name the sandbox depends on, or a route to anything
 * but a services instance reaches another project's data or the hub.
 */

describe('userOf', () => {
  // Bug caught: two projects reaching one user (provision resets its password for both), or a name
  // a service refuses.
  test.each([1, 42, 9_007_199_254_740_991])('project %p', (id) => {
    expect(userOf(id)).toBe(`hub_p${id}`);
    for (const definition of [postgres, mysql, dragonfly]) {
      expect(definition.namePattern.test(userOf(id))).toBe(true);
    }
  });
});

describe('slugOf', () => {
  // Bug caught: a default database name a service refuses, or one too long for a session's copy.
  test.each([
    ['ai-hub', 'ai_hub'],
    ['Thrively', 'thrively'],
    ['Game server', 'game_server'],
    ['2048 clone', 'db_2048_clone'],
    ['Café Ünïcode', 'cafe_unicode'],
    ['---', 'db'],
    ['a very long project name that goes on', 'a_very_long_projec'],
  ])('%p -> %p', (name, slug) => {
    expect(slugOf(name)).toBe(slug);
    expect(databaseRefusal(mysql, slug, 'session')).toBeNull();
  });
});

describe('sessionDatabase', () => {
  // Bug caught: a session getting a new database each launch, or two sessions one database.
  test('is stable per session and distinct between sessions', () => {
    const one = sessionDatabase('shop', '5f0c7d1e-0000-4000-8000-000000000001');
    expect(one).toMatch(/^shop_s[0-9a-f]{12}$/);
    expect(sessionDatabase('shop', '5f0c7d1e-0000-4000-8000-000000000001')).toBe(one);
    expect(sessionDatabase('shop', '5f0c7d1e-0000-4000-8000-000000000002')).not.toBe(one);
  });
});

describe('databaseRefusal', () => {
  // Bug caught: a system schema, a name whose scratch names reach one, a reserved Postgres name, a
  // name with a capital or a dash, or a session-scoped name whose copies the service would refuse,
  // accepted; a fine name refused.
  test.each([
    [mysql, 'shop', 'project', null],
    [mysql, 'mysql', 'project', 'databaseNameInvalid'],
    [mysql, 'information', 'project', 'databaseNameInvalid'],
    [mysql, 'a'.repeat(32), 'project', null],
    [mysql, 'a'.repeat(33), 'project', 'databaseNameInvalid'],
    [mysql, 'a'.repeat(18), 'session', null],
    [mysql, 'a'.repeat(19), 'session', 'databaseNameInvalid'],
    [postgres, 'template1', 'project', 'databaseNameInvalid'],
    [postgres, 'pg_shop', 'project', 'databaseNameInvalid'],
    [postgres, 'a'.repeat(40), 'session', null],
    [postgres, 'Shop', 'project', 'databaseNameInvalid'],
    [postgres, 'shop-test', 'project', 'databaseNameInvalid'],
  ] as const)('%#: %p %p', (definition, name, scope, code) => {
    expect(databaseRefusal(definition, name, scope)?.code ?? null).toBe(code);
  });
});

describe('envNameRefusal', () => {
  // Bug caught: a variable named like the sandbox's proxy, the CLI's or the loader's, or one a typed
  // secret or another attachment already has, accepted; or a name the hub's own configuration used
  // (which the sandbox never sees) refused.
  const taken = {
    secrets: new Map([['DB_PASSWORD', 'Database password']]),
    attachments: new Map([['REDIS_URL', 'Dragonfly 1.38.0']]),
  };
  test.each([
    ['DATABASE_URL', null],
    ['POSTGRES_PASSWORD', null],
    ['HUB_ANYTHING', null],
    ['GITHUB_TOKEN', null],
    ['HTTPS_PROXY', 'envNameReserved'],
    ['no_proxy', 'envNameInvalid'],
    ['CLAUDE_CONFIG_DIR', 'envNameReserved'],
    ['NODE_OPTIONS', 'envNameReserved'],
    ['LD_PRELOAD', 'envNameReserved'],
    ['DB_PASSWORD', 'envNameSecret'],
    ['REDIS_URL', 'envNameAttachment'],
    ['db_host', 'envNameInvalid'],
    ['', 'envNameInvalid'],
    ['A'.repeat(129), 'envNameInvalid'],
  ])('%p', (name, code) => {
    const got: string | null = envNameRefusal(name, taken, 'Shop')?.code ?? null;
    expect(got).toBe(code);
  });
});

describe('allocateSandboxPorts', () => {
  // Bug caught: two services on one sandbox port, the proxy's port given out, a port under 1024
  // (the relay cannot bind it), or ports that change between launches of the same attachments.
  test.each([
    [
      'each its own default',
      [
        [1, 5432],
        [2, 6379],
      ],
      [
        [1, 5432],
        [2, 6379],
      ],
    ],
    [
      'a taken default falls back to the lowest free',
      [
        [1, 5432],
        [2, 5432],
        [3, 5432],
      ],
      [
        [1, 5432],
        [2, 1024],
        [3, 1025],
      ],
    ],
    ['never the proxy', [[1, 3128]], [[1, 1024]]],
    ['never under 1024', [[1, 80]], [[1, 1024]]],
    [
      'one instance once',
      [
        [1, 5432],
        [1, 5432],
      ],
      [[1, 5432]],
    ],
    ['none', [], []],
  ] as const)('%s', (_name, wants, ports) => {
    const given = allocateSandboxPorts(
      wants.map(([instanceId, preferred]) => ({ instanceId, preferred })),
    );
    expect([...given]).toEqual(ports.map(([id, port]) => [id, port]));
    expect([
      ...allocateSandboxPorts(wants.map(([instanceId, preferred]) => ({ instanceId, preferred }))),
    ]).toEqual([...given]);
  });
});

describe('checkRoute', () => {
  // Bug caught: a route to the hub, the compose services or the host accepted because a row said
  // so, an instance port outside the allocated range, or the proxy's sandbox port.
  const allowed = { host: 'services-host', portRange: { min: 20_000, max: 29_999 } };
  test.each([
    ['services-host', 20_000, 5432, true],
    ['services-host', 29_999, 1024, true],
    ['services-host', 19_999, 5432, false],
    ['services-host', 30_000, 5432, false],
    ['postgres', 20_000, 5432, false],
    ['server', 3200, 5432, false],
    ['127.0.0.1', 20_000, 5432, false],
    ['services-host', 20_000, 3128, false],
    ['services-host', 20_000, 1023, false],
  ] as const)('%s:%p from %p', (host, port, sandboxPort, ok) => {
    const route = { sandboxPort, target: { host, port } };
    let accepted = true;
    try {
      checkRoute(route, allowed);
    } catch {
      accepted = false;
    }
    expect(accepted).toBe(ok);
  });
});
