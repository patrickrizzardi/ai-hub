import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startFakeDaemon } from './fakeDaemon';
import type { FakeDaemon } from './fakeDaemon';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * The services' routes (transport/http/services.ts) through the real HTTP layer, a real database,
 * and the real daemon client against a fake Engine API on a unix socket (fakeDaemon.ts). Medium
 * tier: one flow per route group, and the pushes every signed-in client gets. The instance routes
 * are services-access.test.ts's.
 */

let h: Harness;
let fake: FakeDaemon;
let owner: number;
let other: number;
let watcher: SocketClient;

beforeAll(async () => {
  fake = await startFakeDaemon();
  Bun.env['SERVICES_SOCKET'] = fake.socket;
  h = await startHarness();
  owner = await h.newUser();
  other = await h.newUser();
  watcher = h.connect(other);
  await watcher.opened;
});

afterAll(async () => {
  await watcher.close();
  const { serviceInstances } = await import('../modules/services/services');
  serviceInstances().close();
  await h.stop();
  await fake.stop();
});

describe('the service settings', () => {
  // Medium tier. Bug caught: a PATCH answering less than the full view or writing part of an invalid
  // body; null not clearing back to the default; an unknown service not answering 404; another
  // signed-in client never told (the settings are the hub's, not one user's).
  test('read, change, clear, and every client is told', async () => {
    const before = await h.api(owner, 'GET', '/api/v1/services');
    expect(before.status).toBe(200);
    expect(before.json.idleMinutes).toEqual({
      value: 30,
      source: 'default',
      stored: null,
      fallback: 30,
    });
    expect(before.json.services.map((s: { service: string }) => s.service)).toEqual([
      'postgres',
      'mysql',
      'dragonfly',
    ]);
    const changed = await h.api(owner, 'PATCH', '/api/v1/services/mysql', {
      enabled: true,
      allowedVersions: ['8.4', '5.7'],
    });
    expect(changed.status).toBe(200);
    expect(changed.json.enabled).toEqual({
      value: true,
      source: 'stored',
      stored: true,
      fallback: false,
    });
    expect(changed.json.allowedVersions.value).toEqual(['8.4', '5.7']);
    // each version it added, looked up on the registry (none is reachable here: unconfirmed)
    const { checked, ...settings } = changed.json;
    expect(checked).toEqual([
      { version: '8.4', verified: false, registry: 'Docker Hub' },
      { version: '5.7', verified: false, registry: 'Docker Hub' },
    ]);
    const pushed = await watcher.next(
      (m) => m.type === 'rowUpdated' && m.kind === 'serviceSettings' && m.row.service === 'mysql',
    );
    expect(pushed.row).toEqual(settings);
    const invalid = await h.api(owner, 'PATCH', '/api/v1/services/mysql', {
      enabled: false,
      allowedVersions: ['evil.io/mysql:8'],
    });
    expect(invalid.status).toBe(400);
    expect((await h.api(owner, 'GET', '/api/v1/services/mysql')).json.enabled.value).toBe(true);
    const cleared = await h.api(owner, 'PATCH', '/api/v1/services/mysql', {
      allowedVersions: null,
    });
    expect(cleared.json.allowedVersions).toMatchObject({ value: ['9.7'], source: 'default' });
    expect((await h.api(owner, 'GET', '/api/v1/services/redis')).status).toBe(404);
    const idle = await h.api(owner, 'PATCH', '/api/v1/services', { idleMinutes: 5 });
    expect(idle.json.idleMinutes).toMatchObject({ value: 5, source: 'stored' });
    expect((await h.api(owner, 'PATCH', '/api/v1/services', { idleMinutes: 1441 })).status).toBe(
      400,
    );
  });

  // Medium tier. Bug caught: the version check not routed, not naming the registry, answering 500
  // for a version outside the tag alphabet, or 200 for an unknown service.
  test('a version check answers its status and registry, and refuses what is not a tag', async () => {
    const checked = await h.api(owner, 'POST', '/api/v1/services/dragonfly/check-version', {
      version: '1.38.0',
    });
    // the harness's checker reaches no registry: unverified
    expect([checked.status, checked.json]).toEqual([
      200,
      { status: 'unverified', registry: 'GitHub Container Registry' },
    ]);
    const statuses = await Promise.all(
      [
        ['postgres', { version: 'evil.io/postgres:18' }],
        ['postgres', { version: '18', extra: true }],
        ['redis', { version: '7' }],
      ].map(
        async ([service, body]) =>
          (await h.api(owner, 'POST', `/api/v1/services/${String(service)}/check-version`, body))
            .status,
      ),
    );
    expect(statuses).toEqual([400, 400, 404]);
  });
});
