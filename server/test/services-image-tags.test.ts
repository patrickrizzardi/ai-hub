import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { Server } from 'bun';
import { postgres } from '../modules/services/definitions/postgres';
import { createTagChecker } from '../modules/services/imageTags';
import type { ImageRegistry, TagState } from '../modules/services/imageTags';
import { createRegistry } from '../modules/services/registry';
import { startScratchDatabase } from './harness';
import type { ScratchDatabase } from './harness';

/*
 * Looking an allowed version's tag up on its image registry (modules/services/imageTags.ts) and the
 * settings update that does it (settings.ts updateServiceSettings), with the registry faked at the
 * network boundary: a Bun.serve that speaks the Distribution API's anonymous flow (GET /v2/ answering
 * 401 with a Bearer challenge, the realm's token, HEAD of the manifest). High tier: the lookup takes
 * a URL from a registry's answer (the realm) and a tag the owner typed, so where it may go and what
 * it treats as an answer are the contract.
 */

interface Fake {
  // GET /v2/: a Bearer challenge naming `realm`, or open (no token needed)
  v2: 'challenge' | 'open';
  realm: string;
  token: 'ok' | 'redirect' | 'fail';
  // the manifest's status per tag (404 for one not listed), or no answer at all
  manifests: Record<string, number | 'hang'>;
  // every request, as "<method> <path and query> <authorization> <accept has an index type>"
  seen: Array<string>;
}

let server: Server<undefined>;
let fake: Fake;
let db: ScratchDatabase;

const fresh = (): Fake => ({
  v2: 'challenge',
  realm: '',
  token: 'ok',
  manifests: { '18': 200, '17': 503 },
  seen: [],
});

const hub = (): ImageRegistry => ({
  url: `http://127.0.0.1:${server.port}`,
  label: 'Fake Hub',
  repository: 'library/postgres',
  authHosts: [`127.0.0.1:${server.port}`],
});

beforeAll(async () => {
  db = await startScratchDatabase();
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const accept = (request.headers.get('accept') ?? '').includes(
        'application/vnd.oci.image.index.v1+json',
      );
      fake.seen.push(
        `${request.method} ${url.pathname}${url.search} ${request.headers.get('authorization') ?? '-'} ${accept}`,
      );
      if (url.pathname === '/v2/') {
        return fake.v2 === 'open'
          ? new Response('{}')
          : new Response('{}', {
              status: 401,
              headers: {
                'www-authenticate': `Bearer realm="${fake.realm}",service="fake.registry"`,
              },
            });
      }
      // where the redirect points: a token that would let the lookup go on, had it followed
      if (url.pathname === '/elsewhere') return Response.json({ token: 'tok-1' });
      if (url.pathname === '/token') {
        if (fake.token === 'redirect') {
          return new Response(null, {
            status: 307,
            headers: { location: `http://127.0.0.1:${server.port}/elsewhere` },
          });
        }
        if (fake.token === 'fail') return new Response('down', { status: 500 });
        return Response.json({ token: 'tok-1' });
      }
      const tag = /^\/v2\/library\/postgres\/manifests\/(.+)$/.exec(url.pathname)?.[1];
      const status = tag === undefined ? 404 : (fake.manifests[tag] ?? 404);
      if (status === 'hang') return new Promise<Response>(() => undefined);
      return new Response(null, { status });
    },
  });
});

beforeEach(() => {
  fake = fresh();
  fake.realm = `http://127.0.0.1:${server.port}/token`;
});

afterAll(async () => {
  await server.stop(true);
  await db.stop();
});

describe('looking a tag up on its registry', () => {
  const token = `GET /token?scope=repository%3Alibrary%2Fpostgres%3Apull&service=fake.registry - false`;
  /*
   * Bug caught, one per row: a tag that exists answered as anything else, or looked up without the
   * pull token or the manifest index types (a multi-arch tag a registry would answer 404 for); one
   * that does not exist answered as unverified (the owner is never told) or exists; a token realm
   * on a host the registry does not list followed (an answer from the registry sends the hub
   * anywhere); a redirect followed; a 429, a 5xx or no answer taken for the tag's absence (a
   * busy registry refusing a good version) or hanging the update; a registry that asks no token
   * not checked.
   */
  test.each<[string, Partial<Fake>, string, TagState, Array<string>]>([
    [
      'a tag that exists',
      {},
      '18',
      'exists',
      ['GET /v2/ - false', token, 'HEAD /v2/library/postgres/manifests/18 Bearer tok-1 true'],
    ],
    [
      'a tag that does not',
      {},
      '99',
      'notFound',
      ['GET /v2/ - false', token, 'HEAD /v2/library/postgres/manifests/99 Bearer tok-1 true'],
    ],
    [
      'a realm on a host it does not list',
      { realm: 'REALM_ELSEWHERE' },
      '18',
      'unverified',
      ['GET /v2/ - false'],
    ],
    [
      'a token endpoint that redirects',
      { token: 'redirect' },
      '18',
      'unverified',
      ['GET /v2/ - false', token],
    ],
    [
      'a token endpoint that fails',
      { token: 'fail' },
      '18',
      'unverified',
      ['GET /v2/ - false', token],
    ],
    [
      'a 429',
      { manifests: { '18': 429 } },
      '18',
      'unverified',
      ['GET /v2/ - false', token, 'HEAD /v2/library/postgres/manifests/18 Bearer tok-1 true'],
    ],
    [
      'a 503',
      {},
      '17',
      'unverified',
      ['GET /v2/ - false', token, 'HEAD /v2/library/postgres/manifests/17 Bearer tok-1 true'],
    ],
    [
      'no answer within the deadline',
      { manifests: { '18': 'hang' } },
      '18',
      'unverified',
      ['GET /v2/ - false', token, 'HEAD /v2/library/postgres/manifests/18 Bearer tok-1 true'],
    ],
    [
      'a registry that asks no token',
      { v2: 'open' },
      '18',
      'exists',
      ['GET /v2/ - false', 'HEAD /v2/library/postgres/manifests/18 - true'],
    ],
  ])('%s', async (_case, change, tag, state, seen) => {
    Object.assign(fake, change);
    // the same server under a name the registry does not list
    if (fake.realm === 'REALM_ELSEWHERE') fake.realm = `http://localhost:${server.port}/token`;
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const checker = createTagChecker({ timeoutMs: 50 });
      expect(await checker.check(hub(), tag)).toBe(state);
    } finally {
      warned.mockRestore();
    }
    expect(fake.seen).toEqual(seen);
  });

  // Bug caught: every check of one tag asking the registry again (an owner's edits of the list, one
  // per keystroke of a typo, each a round of requests), a tag kept past its time (one pushed since
  // stays refused), or an unverified answer kept (the registry is never asked again once it is up).
  test('keeps an answer a while: a tag that exists 10 minutes, one that does not 1 minute, unverified never', async () => {
    let now = 0;
    const checker = createTagChecker({ now: () => now });
    const asked = async (tag: string): Promise<number> => {
      const before = fake.seen.length;
      await checker.check(hub(), tag);
      return fake.seen.length - before;
    };
    expect([await asked('18'), await asked('99'), await asked('17')]).toEqual([3, 3, 3]);
    now = 59_000;
    expect([await asked('18'), await asked('99'), await asked('17')]).toEqual([0, 0, 3]);
    now = 61_000;
    expect([await asked('18'), await asked('99')]).toEqual([0, 3]);
    now = 61_000 + 10 * 60_000;
    expect(await asked('18')).toBe(3);
  });

  // Bug caught: a tag outside the tag grammar (a path, a query) reaching the registry's URL.
  test('refuses a tag that is not one before any request', async () => {
    await expect(createTagChecker().check(hub(), '../../v2/_catalog')).rejects.toThrow(
      'is not an image tag',
    );
    expect(fake.seen).toEqual([]);
  });
});

describe('a settings update that adds an allowed version', () => {
  const settings = async (): Promise<typeof import('../modules/services/settings')> =>
    import('../modules/services/settings');
  const catalog = (): ReturnType<typeof createRegistry> =>
    createRegistry([{ ...postgres, imageRegistry: hub() }]);

  beforeEach(async () => {
    const { default: ServiceSetting } = await import('../database/models/ServiceSetting');
    await ServiceSetting.destroy({ where: {} });
  });

  /*
   * Medium tier (the settings route's outcomes the Add version dialog shows apart). Bug caught: a
   * version the registry has no tag for saved (a start pulls it and fails, minutes later), refused
   * without naming the tag and the registry or the field; a version the registry could not be
   * asked about refused (a registry down blocks the owner) or answered as confirmed; a version
   * already allowed looked up again; a version outside the alphabet reaching the network.
   */
  test('refuses one the registry lacks, keeps one it could not ask about unconfirmed', async () => {
    const { updateServiceSettings } = await settings();
    const checker = createTagChecker({ timeoutMs: 50 });
    const missing = await updateServiceSettings(
      'postgres',
      { allowedVersions: ['18', '99'] },
      catalog(),
      checker,
    ).catch((error: unknown) => error as { code?: string; message: string; issues?: unknown });
    expect(missing).toMatchObject({
      code: 'versionNotFound',
      message:
        'Postgres 99 isn\'t on Fake Hub: Fake Hub has no postgres image tagged "99". Check the version for a typo; nothing was saved.',
      issues: [{ path: 'allowedVersions.1' }],
    });
    const saved = await updateServiceSettings(
      'postgres',
      { allowedVersions: ['18', '17'] },
      catalog(),
      checker,
    );
    expect([saved.allowedVersions.stored, saved.checked]).toEqual([
      ['18', '17'],
      [{ version: '17', verified: false, registry: 'Fake Hub' }],
    ]);
    const seenBefore = fake.seen.length;
    const invalid = await updateServiceSettings(
      'postgres',
      { allowedVersions: ['evil.io/postgres:18'] },
      catalog(),
      checker,
    ).catch((error: unknown) => error as Error);
    expect([invalid instanceof Error, fake.seen.length]).toEqual([true, seenBefore]);
  });

  /*
   * High tier (a typed tag reaches a URL path). Bug caught: the dialog's check answering other than
   * the update would (a tag the update refuses shown as there, one it saves unconfirmed shown as
   * missing), not naming the registry, writing a setting, or a tag outside the alphabet reaching the
   * network.
   */
  test('a version check answers what the update would, names the registry, and saves nothing', async () => {
    const { checkVersion, findServiceSettings } = await settings();
    const checker = createTagChecker({ timeoutMs: 50 });
    const answers = await Promise.all(
      ['18', '99', '17'].map(async (version) =>
        checkVersion('postgres', { version }, catalog(), checker),
      ),
    );
    expect(answers).toEqual([
      { status: 'exists', registry: 'Fake Hub' },
      { status: 'missing', registry: 'Fake Hub' },
      { status: 'unverified', registry: 'Fake Hub' },
    ]);
    const seenBefore = fake.seen.length;
    const invalid = await checkVersion(
      'postgres',
      { version: 'evil.io/postgres:18' },
      catalog(),
      checker,
    ).catch((error: unknown) => error as Error);
    expect([invalid instanceof Error, fake.seen.length]).toEqual([true, seenBefore]);
    expect((await findServiceSettings('postgres', catalog())).allowedVersions.stored).toBeNull();
  });
});
