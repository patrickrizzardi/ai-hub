import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { BrowserAllowedHostViewSchema } from '../../shared/validation/BrowserAllowedHost';
import { startHarness } from './harness';
import type { Harness } from './harness';

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
});

afterAll(async () => {
  await h.stop();
});

const hostsUrl = (projectId: number, hostId?: number): string =>
  `/api/v1/projects/${projectId}/browser-hosts${hostId === undefined ? '' : `/${hostId}`}`;

describe('a project allowed browser hosts', () => {
  test('Medium: create, list, update and delete return the full row and keep the list per project', async () => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'Deals');
    const otherProject = await h.newProject(user, 'Other');

    const empty = await h.api(user, 'GET', hostsUrl(projectId));
    expect(empty.status).toBe(200);
    expect(empty.json).toEqual([]);

    const created = await h.api(user, 'POST', hostsUrl(projectId), {
      host: 'https://Dev.TaloDeals.com/some/path?x=1',
    });
    expect(created.status).toBe(201);
    const row = v.parse(BrowserAllowedHostViewSchema, created.json);
    expect(row).toMatchObject({ projectId, host: 'dev.talodeals.com', port: 443 });

    const wildcard = await h.api(user, 'POST', hostsUrl(projectId), { host: '*.example.com:8443' });
    expect(wildcard.status).toBe(201);
    expect(wildcard.json).toMatchObject({ host: '*.example.com', port: 8443 });

    const listed = await h.api(user, 'GET', hostsUrl(projectId));
    expect((listed.json as Array<{ host: string }>).map((entry) => entry.host)).toEqual([
      'dev.talodeals.com',
      '*.example.com',
    ]);
    expect((await h.api(user, 'GET', hostsUrl(otherProject))).json).toEqual([]);

    const updated = await h.api(user, 'PUT', hostsUrl(projectId, row.id), {
      host: 'staging.talodeals.com:444',
    });
    expect(updated.status).toBe(200);
    expect(updated.json).toMatchObject({ id: row.id, host: 'staging.talodeals.com', port: 444 });

    const deleted = await h.api(user, 'DELETE', hostsUrl(projectId, row.id));
    expect(deleted.status).toBe(204);
    expect((await h.api(user, 'GET', hostsUrl(projectId))).json).toHaveLength(1);
    expect((await h.api(user, 'DELETE', hostsUrl(projectId, row.id))).status).toBe(404);
  });

  test.each([
    ['a duplicate in another spelling', 'https://DEV.talodeals.com', 409],
    ['an IP literal', '93.184.216.34', 400],
    ['a loopback name', 'localhost', 400],
    ['an http address', 'http://dev.talodeals.com', 400],
    ['a bare wildcard', '*', 400],
    ['a public-suffix wildcard', '*.co.uk', 400],
    ['a wildcard that is not the leftmost label', 'dev.*.talodeals.com', 400],
    ['a path only', '/admin', 400],
  ])('Medium: refuses %s', async (_name, host, status) => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'Refusals');
    const first = await h.api(user, 'POST', hostsUrl(projectId), { host: 'dev.talodeals.com' });
    expect(first.status).toBe(201);
    const refused = await h.api(user, 'POST', hostsUrl(projectId), { host });
    expect(refused.status).toBe(status);
    expect(typeof refused.json.error === 'string' || Array.isArray(refused.json.issues)).toBe(true);
    expect(await h.api(user, 'GET', hostsUrl(projectId))).toMatchObject({
      json: [{ host: 'dev.talodeals.com' }],
    });
  });

  test('Medium: an update onto an existing entry is a conflict and changes nothing', async () => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'Dupes');
    await h.api(user, 'POST', hostsUrl(projectId), { host: 'a.example.com' });
    const second = await h.api(user, 'POST', hostsUrl(projectId), { host: 'b.example.com' });
    const clash = await h.api(user, 'PUT', hostsUrl(projectId, second.json.id), {
      host: 'a.example.com',
    });
    expect(clash.status).toBe(409);
    expect((await h.api(user, 'GET', hostsUrl(projectId))).json).toHaveLength(2);
  });

  test("High: another user cannot read, add to, change or delete a project's list", async () => {
    const owner = await h.newUser();
    const stranger = await h.newUser();
    const projectId = await h.newProject(owner, 'Mine');
    const created = await h.api(owner, 'POST', hostsUrl(projectId), { host: 'dev.talodeals.com' });
    const hostId = created.json.id as number;

    expect((await h.api(stranger, 'GET', hostsUrl(projectId))).status).toBe(404);
    expect(
      (await h.api(stranger, 'POST', hostsUrl(projectId), { host: 'evil.example.com' })).status,
    ).toBe(404);
    expect(
      (await h.api(stranger, 'PUT', hostsUrl(projectId, hostId), { host: 'evil.example.com' }))
        .status,
    ).toBe(404);
    expect((await h.api(stranger, 'DELETE', hostsUrl(projectId, hostId))).status).toBe(404);
    expect((await h.api(owner, 'GET', hostsUrl(projectId))).json).toMatchObject([
      { host: 'dev.talodeals.com' },
    ]);
  });
});
