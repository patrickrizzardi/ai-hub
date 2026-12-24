import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { signatureMatches, signatureOf } from '../modules/githubWebhook/signature';

const HUB_URL = 'https://hub.test';
const WEBHOOK_URL = `${HUB_URL}/api/v1/webhooks/github`;
const HUB_EVENTS = ['check_suite', 'check_run', 'workflow_run', 'status', 'pull_request', 'push'];

const currentHook = (id: number): object => ({
  id,
  active: true,
  events: HUB_EVENTS,
  config: { url: WEBHOOK_URL, content_type: 'json' },
});

let h: Harness;
let api: FakeGithub;
let slugCounter = 0;

const warnings: Array<string> = [];

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url, realAuth: true });
  spyOn(console, 'warn').mockImplementation((...args: Array<unknown>) => {
    warnings.push(args.map(String).join(' '));
  });
});

afterAll(async () => {
  await h.stop();
  await api.stop();
});

interface Repo {
  user: number;
  project: number;
  slug: string;
}

const newRepo = async (userId?: number): Promise<Repo> => {
  slugCounter += 1;
  const slug = `octo/hooks${slugCounter}`;
  const user = userId ?? (await h.newUser());
  if (userId === undefined) await h.newGitToken(user);
  const made = await h.newHubProject(user, `Hooks ${slugCounter}`);
  const { default: Project } = await import('../database/models/Project');
  const row = await Project.findByPk(made.id);
  if (row === null) throw new Error('no project');
  await row.update({
    githubUrl: `https://github.com/${slug}`,
    gitApprovals: { ...row.gitApprovals, merge: 'gated' },
  });
  api.route('GET', `/repos/${slug}/pulls`, { body: [] });
  return { user, project: made.id, slug };
};

const secretOf = async (userId: number): Promise<string> => {
  const { ensureWebhookSecret } = await import('../modules/secrets/webhookSecret');
  return ensureWebhookSecret(userId);
};

const listReads = (slug: string): number =>
  api.requests.filter(
    ({ method, path }) => method === 'GET' && path.startsWith(`/repos/${slug}/pulls?`),
  ).length;

const deliver = async (options: {
  slug: string;
  event?: string;
  action?: string;
  secret?: string;
  signature?: string | null;
  method?: string;
  alter?: boolean;
}): Promise<Response> => {
  const { slug, event = 'check_suite', action = 'completed', method = 'POST' } = options;
  const body = JSON.stringify({
    action,
    repository: { full_name: slug },
    check_suite: { head_sha: 'a'.repeat(40) },
  });
  const signature =
    options.signature === undefined ? signatureOf(options.secret ?? '', body) : options.signature;
  return fetch(`${h.baseUrl}/api/v1/webhooks/github`, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      ...(signature === null ? {} : { 'x-hub-signature-256': signature }),
    },
    ...(method === 'GET' ? {} : { body: options.alter === true ? `${body} ` : body }),
  });
};

const settled = async (): Promise<void> => {
  const { whenEvaluationsSettle } = await import('../modules/autoMerge');
  await whenEvaluationsSettle();
};

describe('the signature of a delivery', () => {
  const body = '{"action":"completed"}';
  const good = signatureOf('s3cret', body);

  test.each([
    ['the right secret', 's3cret', body, good, true],
    ['another secret', 'other', body, good, false],
    ['an altered body', 's3cret', `${body} `, good, false],
    ['no header', 's3cret', body, undefined, false],
    ['the sha1 header GitHub also sends', 's3cret', body, `sha1=${'a'.repeat(40)}`, false],
    ['upper-case hex', 's3cret', body, good.toUpperCase().replace('SHA256=', 'sha256='), false],
    ['a short digest', 's3cret', body, 'sha256=abcd', false],
    ['an empty header', 's3cret', body, '', false],
  ])(
    'High: a delivery with %s accepted as signed by GitHub, or the right one refused',
    (_name, secret, text, header, expected) => {
      expect(signatureMatches(secret, text, header)).toBe(expected);
    },
  );
});

describe('the webhook route', () => {
  test.each([
    ['the wrong secret', { secret: 'not-the-secret' }],
    ['no signature', { signature: null }],
    ['a malformed signature', { signature: 'sha256=zz' }],
    ['an altered body', { alter: true }],
  ] as Array<[string, { secret?: string; signature?: string | null; alter?: boolean }]>)(
    'High: a delivery signed with %s starting an evaluation, or answered with anything but 401',
    async (_name, given) => {
      const repo = await newRepo();
      const secret = await secretOf(repo.user);
      const reads = listReads(repo.slug);
      const response = await deliver({ slug: repo.slug, secret, ...given });
      expect(response.status).toBe(401);
      await settled();
      expect(listReads(repo.slug)).toBe(reads);
    },
  );

  test("High: a delivery for a repository no project is on, or signed with another user's secret, starting an evaluation", async () => {
    const repo = await newRepo();
    const other = await newRepo();
    const secretOfOther = await secretOf(other.user);
    const reads = listReads(repo.slug);
    expect((await deliver({ slug: repo.slug, secret: secretOfOther })).status).toBe(401);
    expect((await deliver({ slug: 'octo/nobody-has-this', secret: secretOfOther })).status).toBe(
      401,
    );
    await settled();
    expect(listReads(repo.slug)).toBe(reads);
  });

  test('High: a signed delivery that finished a check suite not evaluating the pull requests at its head, or a signed one with no need to be signed in being refused', async () => {
    const repo = await newRepo();
    const secret = await secretOf(repo.user);
    const reads = listReads(repo.slug);
    const response = await deliver({ slug: repo.slug, secret });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ status: 202, handled: true });
    await settled();
    expect(listReads(repo.slug)).toBeGreaterThan(reads);
  });

  test.each([
    ['a ping', { event: 'ping' }],
    ['an event the hub does not act on', { event: 'issues' }],
  ])('Medium: %s starting work', async (_name, given) => {
    const repo = await newRepo();
    const secret = await secretOf(repo.user);
    const reads = listReads(repo.slug);
    const response = await deliver({ slug: repo.slug, secret, ...given });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ handled: false });
    await settled();
    expect(listReads(repo.slug)).toBe(reads);
  });

  test('Medium: a method other than POST answered with anything but 405', async () => {
    const repo = await newRepo();
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      const response = await deliver({ slug: repo.slug, method, signature: null });
      expect([method, response.status, response.headers.get('allow')]).toEqual([
        method,
        405,
        'POST',
      ]);
    }
  });
});

describe("a user's webhook secret", () => {
  test('High: two registrations at once making two secrets, or the secret listed or readable like an ordinary one', async () => {
    const user = await h.newUser();
    const values = await Promise.all(Array.from({ length: 5 }, async () => secretOf(user)));
    expect(new Set(values).size).toBe(1);
    const { default: Secret } = await import('../database/models/Secret');
    expect(await Secret.count({ where: { userId: user, kind: 'webhook' } })).toBe(1);
    const { listSecrets, readSecret } = await import('../modules/secrets/store');
    expect(
      (await listSecrets(user, {})).filter(({ kind }) => (kind as string) === 'webhook'),
    ).toEqual([]);
    const row = await Secret.findOne({ where: { userId: user, kind: 'webhook' } });
    await expect(readSecret(user, row?.id ?? 0)).rejects.toThrow('No such secret');
    expect(row?.ciphertext.toString('utf8')).not.toContain(values[0] ?? '');
  });
});

describe('the hub registering its webhook', () => {
  const production = async (work: () => Promise<void>): Promise<void> => {
    Bun.env['APP_ENV'] = 'production';
    Bun.env['HUB_PUBLIC_URL'] = HUB_URL;
    try {
      await work();
    } finally {
      delete Bun.env['APP_ENV'];
      delete Bun.env['HUB_PUBLIC_URL'];
    }
  };

  const register = async (repo: Repo): Promise<void> => {
    const { keepWebhookRegistered } = await import('../modules/githubWebhook/register');
    const { default: Project } = await import('../database/models/Project');
    const { asGithub, gitTokenOf, repoProjectFrom } = await import('../modules/worktrees/project');
    const row = await Project.findByPk(repo.project);
    if (row === null) throw new Error('no project');
    await keepWebhookRegistered(asGithub(repoProjectFrom(row)), await gitTokenOf(repo.user));
  };

  const writesTo = (slug: string, method: string): Array<{ path: string; body: unknown }> =>
    api.requests.filter(
      (request) => request.method === method && request.path.startsWith(`/repos/${slug}/hooks`),
    );

  test('High: a hook registered twice, or registered with the wrong URL, events or secret, or not read back from GitHub', async () => {
    await production(async () => {
      const repo = await newRepo();
      api.route('GET', `/repos/${repo.slug}/hooks?per_page=100`, { body: [] });
      api.route('POST', `/repos/${repo.slug}/hooks`, { body: { id: 7 } });
      api.route('GET', `/repos/${repo.slug}/hooks/7`, { body: currentHook(7) });
      await register(repo);
      await register(repo);
      const [created] = writesTo(repo.slug, 'POST');
      expect(writesTo(repo.slug, 'POST')).toHaveLength(1);
      expect(created?.body).toEqual({
        name: 'web',
        active: true,
        events: HUB_EVENTS,
        config: {
          url: WEBHOOK_URL,
          content_type: 'json',
          secret: await secretOf(repo.user),
          insecure_ssl: '0',
        },
      });
      const { webhookVerified } = await import('../modules/githubEvents');
      expect(webhookVerified(repo.project)).toBe(true);
    });
  });

  test('High: a project whose merge setting is always ask getting no hook, so its stored pull requests never see a delivery', async () => {
    await production(async () => {
      const quiet = await newRepo();
      const { default: Project } = await import('../database/models/Project');
      const row = await Project.findByPk(quiet.project);
      await row?.update({
        gitApprovals: { ...(row?.gitApprovals ?? {}), merge: 'always' } as never,
      });
      api.route('GET', `/repos/${quiet.slug}/hooks?per_page=100`, { body: [] });
      api.route('POST', `/repos/${quiet.slug}/hooks`, { body: { id: 8 } });
      api.route('GET', `/repos/${quiet.slug}/hooks/8`, { body: currentHook(8) });
      await register(quiet);
      expect(writesTo(quiet.slug, 'POST')).toHaveLength(1);
    });
  });

  test('High: a hook that exists with the right URL but too few events being left as it is', async () => {
    await production(async () => {
      const repo = await newRepo();
      api.route('GET', `/repos/${repo.slug}/hooks?per_page=100`, {
        body: [
          {
            id: 9,
            active: true,
            events: ['check_suite'],
            config: { url: WEBHOOK_URL, content_type: 'json' },
          },
        ],
      });
      api.route('PATCH', `/repos/${repo.slug}/hooks/9`, { body: { id: 9 } });
      api.route('GET', `/repos/${repo.slug}/hooks/9`, { body: currentHook(9) });
      await register(repo);
      expect(writesTo(repo.slug, 'POST')).toHaveLength(0);
      const [patched] = writesTo(repo.slug, 'PATCH');
      expect(patched?.body).toMatchObject({
        events: HUB_EVENTS,
        config: { url: WEBHOOK_URL, secret: await secretOf(repo.user) },
      });
    });
  });

  test('High: a token without the admin:repo_hook scope failing silently, or the hub working around it', async () => {
    await production(async () => {
      const repo = await newRepo();
      api.route('GET', `/repos/${repo.slug}/hooks?per_page=100`, {
        status: 404,
        body: { message: 'Not Found' },
      });
      warnings.length = 0;
      await register(repo);
      expect(warnings.join('\n')).toContain('admin:repo_hook');
      expect(warnings.join('\n')).toContain(repo.slug);
      expect(writesTo(repo.slug, 'POST')).toHaveLength(0);
    });
  });

  test('Medium: no hook registered while the hub is not in production or has no public address', async () => {
    const repo = await newRepo();
    api.route('GET', `/repos/${repo.slug}/hooks?per_page=100`, { body: [] });
    await register(repo);
    expect(api.requests.some(({ path }) => path.startsWith(`/repos/${repo.slug}/hooks`))).toBe(
      false,
    );
  });
});
