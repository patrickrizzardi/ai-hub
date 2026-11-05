import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as v from 'valibot';
import { ErrorResponseSchema } from '../../shared/validation/ErrorResponse';
import {
  SecretEventPageSchema,
  SecretImportResultSchema,
  SecretViewSchema,
} from '../../shared/validation/Secret';
import { startHarness } from './harness';
import type { ApiResponse, Harness } from './harness';

/*
 * The secrets store's endpoints (transport/http/secrets.ts, modules/secrets/) through the real HTTP
 * layer and a real database, with GitHub replaced by a local server at the network boundary. High
 * tier (secrets, untrusted input, authz): the write-only rule, the cross-user rule, the in-use
 * refusals and the import's per-item judgement each get their edges. Run with the compose stack up:
 * see harness.ts.
 */

let h: Harness;
let store: typeof import('../modules/secrets/store');
const api = '/api/v1';

// The fake GitHub API: GET /user answers by the token it is sent; every Authorization it sees is
// kept, to show the token went to GitHub and nowhere else. ghp_slow waits for `hold` to be
// released, so a Test stays in flight; `asked` is called as each request arrives.
const github = {
  seen: [] as Array<string>,
  hold: Promise.resolve(),
  asked: (): void => undefined,
};
const fakeGithub = Bun.serve({
  port: 0,
  fetch: async (request) => {
    const auth = request.headers.get('authorization') ?? '';
    github.seen.push(auth);
    github.asked();
    if (auth === 'Bearer ghp_slow') {
      await github.hold;
      return Response.json({ login: 'patrick' });
    }
    if (auth === 'Bearer ghp_good') return Response.json({ login: 'patrick' });
    if (auth === 'Bearer ghp_revoked')
      return Response.json({ message: 'Bad credentials' }, { status: 401 });
    return new Response('down', { status: 502 });
  },
});

beforeAll(async () => {
  h = await startHarness({ githubApi: `http://127.0.0.1:${fakeGithub.port}` });
  store = await import('../modules/secrets/store');
});

afterAll(async () => {
  await h.stop();
  await fakeGithub.stop(true);
});

const view = (res: ApiResponse): v.InferOutput<typeof SecretViewSchema> =>
  v.parse(SecretViewSchema, res.json);

const projectSecret = async (
  user: number,
  projectId: number,
  fields: {
    envName: string;
    name?: string;
    value?: string;
    expiresAt?: string | null;
    plain?: boolean;
  },
): Promise<ApiResponse> =>
  h.api(user, 'POST', `${api}/secrets`, {
    kind: 'project',
    projectId,
    name: fields.envName,
    value: 'v4lue',
    ...fields,
  });

const githubProject = async (user: number, name: string): Promise<number> => {
  const { default: Project } = await import('../database/models/Project');
  return (
    await Project.create({
      userId: user,
      name,
      githubUrl: `https://github.com/acme/${name}`,
      workspacePath: null,
    })
  ).id;
};

// The stored ciphertext of a secret, in the encodings a leak would take.
const sealedForms = async (id: number): Promise<Array<string>> => {
  const { default: Secret } = await import('../database/models/Secret');
  const row = await Secret.findByPk(id);
  if (row === null) return [];
  return [
    row.ciphertext.toString('base64'),
    row.ciphertext.toString('hex'),
    row.ciphertext.toString('base64url'),
  ];
};

describe('a value is write-only', () => {
  // High tier. Bug caught: a value or its ciphertext in any answer (create, list, patch, import,
  // test, events, an error), in a pushed websocket row, in a change-log row, or in a log line; a
  // multi-line value changed on its way through; or the consumer read not stamping lastUsedAt or
  // not pushing the fresh row.
  test('no answer, push, log line or audit row carries it, and readSecret gives it back exactly', async () => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'Storefront');
    const value = `-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1r${crypto.randomUUID()}\n-----END OPENSSH PRIVATE KEY-----\n`;
    const logged: Array<unknown> = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      spyOn(console, level).mockImplementation((...args: Array<unknown>) => {
        logged.push(args);
      }),
    );
    const client = h.connect(user);
    await client.opened;
    try {
      const created = await projectSecret(user, projectId, {
        envName: 'DEPLOY_SSH_KEY',
        name: 'Deploy key',
        value,
      });
      expect(created.status).toBe(201);
      const secret = view(created);
      expect([secret.multiline, secret.kind, secret.envName, secret.lastUsedAt]).toEqual([
        true,
        'project',
        'DEPLOY_SSH_KEY',
        null,
      ]);
      const answers: Array<ApiResponse> = [
        created,
        await h.api(user, 'GET', `${api}/secrets`),
        await h.api(user, 'PATCH', `${api}/secrets/${secret.id}`, {
          value: `${value}\n`,
          name: 'Deploy',
        }),
        await h.api(user, 'POST', `${api}/secrets/import`, {
          projectId,
          items: [{ envName: 'DEPLOY_SSH_KEY', value, policy: 'replace' }],
        }),
        await h.api(user, 'POST', `${api}/secrets/${secret.id}/test`),
        await h.api(user, 'PATCH', `${api}/secrets/${secret.id}`, { value: `${value}\0` }),
        await h.api(user, 'GET', `${api}/secrets/events`),
      ];
      expect(answers.map(({ status }) => status)).toEqual([201, 200, 200, 200, 400, 400, 200]);

      expect(
        await store.readSecret(user, { kind: 'project', projectId, envName: 'DEPLOY_SSH_KEY' }),
      ).toBe(value);
      const pushed = await client.next((m) => m.type === 'rowUpdated' && m.kind === 'secret');
      expect(v.parse(SecretViewSchema, pushed.row).lastUsedAt).not.toBeNull();

      const { default: SecretEvent } = await import('../database/models/SecretEvent');
      const audit = JSON.stringify(await SecretEvent.findAll({ where: { userId: user } }));
      const sealed = await sealedForms(secret.id);
      const everything = [
        ...answers.map(({ text }) => text),
        JSON.stringify(client.received),
        audit,
        JSON.stringify(logged),
      ];
      for (const text of everything) {
        expect(text).not.toContain('b3BlbnNzaC1r');
        for (const form of sealed) expect(text).not.toContain(form);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
      await client.close();
    }
  });
});

describe("another user's secrets", () => {
  // High tier (authz), one negative per resource type. Bug caught: user B reading, changing,
  // testing or deleting user A's secret, writing a secret into A's project (directly or by import),
  // reading A's change log, or a consumer read across users.
  test('are invisible and untouchable', async () => {
    const owner = await h.newUser();
    const stranger = await h.newUser();
    const projectId = await h.newProject(owner, 'Mine');
    const secret = view(await projectSecret(owner, projectId, { envName: 'API_KEY' }));
    const git = view(
      await h.api(owner, 'POST', `${api}/secrets`, { kind: 'git', value: 'ghp_good' }),
    );
    const tries = [
      await h.api(stranger, 'PATCH', `${api}/secrets/${secret.id}`, { value: 'stolen' }),
      await h.api(stranger, 'DELETE', `${api}/secrets/${secret.id}`),
      await h.api(stranger, 'POST', `${api}/secrets/${git.id}/test`),
      await projectSecret(stranger, projectId, { envName: 'PLANTED' }),
      await h.api(stranger, 'POST', `${api}/secrets/import`, {
        projectId,
        items: [{ envName: 'API_KEY', value: 'x', policy: 'replace' }],
      }),
    ];
    expect(tries.map(({ status }) => status)).toEqual([404, 404, 404, 404, 404]);
    const theirList = await h.api(stranger, 'GET', `${api}/secrets?projectId=${projectId}`);
    const theirLog = await h.api(stranger, 'GET', `${api}/secrets/events`);
    expect([theirList.json, theirLog.json.events]).toEqual([[], []]);
    await expect(store.readSecret(stranger, secret.id)).rejects.toThrow('No such secret');
    expect(await store.readSecret(owner, secret.id)).toBe('v4lue');
  });
});

describe('creating and changing secrets', () => {
  // High tier (untrusted input). Bug caught: each refusal let through or answered with the wrong
  // status: a reserved variable name, a variable or name taken twice in one project, a second
  // GitHub token, a Claude token made outside its account, a git token renamed, an unknown field,
  // a project that does not exist; or a refusal's body quoting the value it was sent.
  test.each([
    ['a reserved variable name', { envName: 'CLAUDE_CONFIG_DIR' }, 400],
    ['the variable name taken', { envName: 'TAKEN' }, 409],
    ['the friendly name taken', { envName: 'OTHER', name: 'TAKEN' }, 409],
    ['an empty value', { envName: 'EMPTY', value: '   ' }, 400],
    ['a value over the cap', { envName: 'HUGE', value: 'sk-x'.repeat(8193) }, 400],
  ])('a project secret with %s is refused', async (_name, fields, status) => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'P');
    expect((await projectSecret(user, projectId, { envName: 'TAKEN' })).status).toBe(201);
    const res = await projectSecret(user, projectId, { value: 'sk-live-quoted', ...fields });
    expect(res.status).toBe(status);
    v.parse(ErrorResponseSchema, res.json);
    expect(res.text).not.toContain('sk-live-quoted');
    expect(res.text).not.toContain('sk-xsk-x');
  });

  test.each([
    ['a second GitHub token', { kind: 'git', value: 'ghp_two' }, 409],
    ['a Claude token outside its account', { kind: 'model', name: 'Claude', value: 'sk-ant' }, 400],
    [
      'a project that does not exist',
      { kind: 'project', projectId: 999_999_999, envName: 'A', name: 'A', value: 'x' },
      404,
    ],
    ['an unknown kind', { kind: 'ssh', value: 'x' }, 400],
  ])('%s is refused', async (_name, body, status) => {
    const user = await h.newUser();
    await h.api(user, 'POST', `${api}/secrets`, { kind: 'git', value: 'ghp_one' });
    expect((await h.api(user, 'POST', `${api}/secrets`, body)).status).toBe(status);
  });

  // Medium tier (the endpoint flow). Bug caught: a rename, a replace or an expiry change not
  // written, not logged, or answered with a stale row; the GitHub token renamable; the derived
  // expiry fields wrong on either side of now; a cleared expiry kept.
  test('rename, replace and expiry each answer the fresh row and write one log line', async () => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'P');
    const soon = new Date(Date.now() + 10.5 * 86_400_000).toISOString();
    const created = view(
      await projectSecret(user, projectId, { envName: 'NPM_TOKEN', expiresAt: soon }),
    );
    expect([created.status, created.expiresInDays]).toEqual(['saved', 11]);
    const path = `${api}/secrets/${created.id}`;
    const renamed = view(await h.api(user, 'PATCH', path, { name: 'Registry token' }));
    const past = view(await h.api(user, 'PATCH', path, { expiresAt: '2020-01-01T00:00:00Z' }));
    const cleared = view(await h.api(user, 'PATCH', path, { expiresAt: null, value: 'new' }));
    expect([
      renamed.name,
      past.status,
      past.expiresInDays !== null && past.expiresInDays < 0,
    ]).toEqual(['Registry token', 'expired', true]);
    expect([cleared.expiresAt, cleared.status]).toEqual([null, 'saved']);
    expect(await store.readSecret(user, created.id)).toBe('new');
    const log = v.parse(
      SecretEventPageSchema,
      (await h.api(user, 'GET', `${api}/secrets/events?projectId=${projectId}`)).json,
    );
    expect(
      log.events.map(({ action, name, previousName }) => [action, name, previousName]),
    ).toEqual([
      ['expiry-changed', 'Registry token', null],
      ['replaced', 'Registry token', null],
      ['expiry-changed', 'Registry token', null],
      ['renamed', 'Registry token', 'NPM_TOKEN'],
      ['created', 'NPM_TOKEN', null],
    ]);
    const git = view(await h.api(user, 'POST', `${api}/secrets`, { kind: 'git', value: 'ghp_x' }));
    expect(git.name).toBe('GitHub token');
    expect((await h.api(user, 'PATCH', `${api}/secrets/${git.id}`, { name: 'Mine' })).status).toBe(
      400,
    );
  });
});

describe('deleting a secret', () => {
  // High tier (data integrity). Bug caught: a delete silently allowed while something needs the
  // secret (the GitHub token while a project from GitHub uses it, a Claude token its account runs on),
  // a refusal without its reasons, or an unused secret that cannot be deleted or leaves no line.
  test('is refused with the reasons while it is in use, and allowed once nothing uses it', async () => {
    const user = await h.newUser();
    const git = view(await h.api(user, 'POST', `${api}/secrets`, { kind: 'git', value: 'ghp_x' }));
    await githubProject(user, 'widget');
    await githubProject(user, 'gadget');
    const listed = (await h.api(user, 'GET', `${api}/secrets?kind=git`)).json;
    expect(listed[0].usedBy.map((u: { name: string }) => u.name)).toEqual(['gadget', 'widget']);
    const refused = await h.api(user, 'DELETE', `${api}/secrets/${git.id}`);
    expect(refused.status).toBe(409);
    expect(v.parse(ErrorResponseSchema, refused.json).reasons).toEqual([
      "gadget and widget use it to reach GitHub, for their clones and their agents' git tools. Replace the token instead, or delete those projects first.",
    ]);

    const accountId = await h.newAccount(user);
    const token = (await h.api(user, 'GET', `${api}/secrets?kind=model`)).json[0];
    expect(token.usedBy).toEqual([{ type: 'account', id: accountId, name: token.name }]);
    expect((await h.api(user, 'DELETE', `${api}/secrets/${token.id}`)).status).toBe(409);

    // Bug caught: a Claude token's value replaced around its account (no plan limits cleared, the
    // value written where only the account writes it)
    const replaced = await h.api(user, 'PATCH', `${api}/secrets/${token.id}`, {
      value: 'sk-x-new',
    });
    expect(replaced.status).toBe(400);
    expect(await store.readSecret(user, token.id)).not.toBe('sk-x-new');

    const projectId = await h.newProject(user, 'P');
    const unused = view(await projectSecret(user, projectId, { envName: 'GONE' }));
    expect((await h.api(user, 'DELETE', `${api}/secrets/${unused.id}`)).status).toBe(204);
    const [last] = (await h.api(user, 'GET', `${api}/secrets/events?limit=1`)).json.events;
    expect([last.action, last.secretId, last.envName]).toEqual(['deleted', unused.id, 'GONE']);
  });
});

describe('importing a .env file', () => {
  // High tier (untrusted input). Bug caught: an item judged wrongly (each row below), a bad item
  // failing the whole import, a replace that changes the name or the expiry, the order of the
  // answer not the order sent, or the log lines of one import not sharing their time.
  test('judges every item on its own and applies the rest together', async () => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'Storefront');
    const expiry = '2030-01-01T00:00:00.000Z';
    await projectSecret(user, projectId, {
      envName: 'STAGING_API_KEY',
      name: 'Staging API key',
      expiresAt: expiry,
    });
    const items = [
      ['STAGING_API_KEY', undefined, 'stg_new', 'replace'],
      ['STRIPE_TEST_KEY', 'Stripe test key', 'sk_test', 'create'],
      ['STRIPE_TEST_KEY', 'Again', 'sk_test2', 'create'],
      ['PATH', 'Path', '/bin', 'create'],
      ['SENTRY_DSN', 'Sentry', '', 'create'],
      ['STAGING_API_KEY2', 'Staging API key', 'x', 'create'],
      ['MISSING', undefined, 'x', 'replace'],
      ['NO_NAME', undefined, 'x', 'create'],
      ['lower', 'Lower', 'x', 'create'],
    ].map(([envName, name, value, policy]) => ({
      envName,
      value,
      policy,
      ...(name === undefined ? {} : { name }),
    }));
    const res = await h.api(user, 'POST', `${api}/secrets/import`, { projectId, items });
    expect(res.status).toBe(200);
    const results = v.parse(v.array(SecretImportResultSchema), res.json.results);
    expect(
      results.map((r) => [r.envName, r.status, r.status === 'rejected' ? r.reason : r.secret.name]),
    ).toEqual([
      ['STAGING_API_KEY', 'replaced', 'Staging API key'],
      ['STRIPE_TEST_KEY', 'created', 'Stripe test key'],
      ['STRIPE_TEST_KEY', 'rejected', 'Listed more than once; only the first was used'],
      ['PATH', 'rejected', 'This name belongs to the hub or the agent sandbox; pick another'],
      ['SENTRY_DSN', 'rejected', 'Value: Must not be empty'],
      ['STAGING_API_KEY2', 'rejected', 'Another secret in this project already has that name'],
      ['MISSING', 'rejected', 'Nothing is saved under this name in this project; choose create'],
      ['NO_NAME', 'rejected', 'Needs a friendly name'],
      [
        'lower',
        'rejected',
        'Must be capital letters, digits and underscores, and not start with a digit',
      ],
    ]);
    const replaced = results[0];
    expect(replaced?.status === 'replaced' && replaced.secret.expiresAt).toBe(expiry);
    expect(
      await store.readSecret(user, { kind: 'project', projectId, envName: 'STAGING_API_KEY' }),
    ).toBe('stg_new');
    const log = (await h.api(user, 'GET', `${api}/secrets/events?limit=2`)).json.events;
    expect(log.map((e: { action: string }) => e.action)).toEqual(['imported', 'imported']);
    expect(log[0].at).toBe(log[1].at);
  });
});

describe('a plain project variable', () => {
  // High tier (secrets). Bug caught: a plain value scrubbed from agent output (Thrively's
  // DB_NAME=thrively turning its GitHub links into [secret: DB_NAME]), a secret left unscrubbed
  // beside a plain one, or a variable made secret again staying out of the next set loaded.
  test('passes through the scrubbing pass, and is scrubbed again once made a secret', async () => {
    const { loadRedactor } = await import('../modules/secrets/userRedactor');
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'Thrively');
    const key = `sk-live-${crypto.randomUUID()}`;
    const plain = view(
      await projectSecret(user, projectId, { envName: 'DB_NAME', value: 'thrively', plain: true }),
    );
    await projectSecret(user, projectId, { envName: 'API_KEY', value: key });
    const reply = `https://github.com/thrively-ai/thrively/pull/356 with ${key}`;
    expect((await loadRedactor(user)).text(reply)).toBe(
      'https://github.com/thrively-ai/thrively/pull/356 with [secret: API_KEY]',
    );
    await h.api(user, 'PATCH', `${api}/secrets/${plain.id}`, { plain: false });
    expect((await loadRedactor(user)).text(reply)).toBe(
      'https://github.com/[secret: DB_NAME]-ai/[secret: DB_NAME]/pull/356 with [secret: API_KEY]',
    );
  });

  // High tier (secrets, untrusted input). Bug caught: a plain value missing from its view, or a
  // secret's value in any answer (create, patch, import, list, the log); the flag not set, kept or
  // switched as create, patch and import say; a GitHub token made plain; a bad plain failing the
  // whole import; or a switch not logged.
  test('shows its value in every view while a secret never does', async () => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'P');
    const hidden = `sk-hidden-${crypto.randomUUID()}`;
    const created = await projectSecret(user, projectId, {
      envName: 'REGION',
      value: 'eu-west-1',
      plain: true,
    });
    const createdSecret = await projectSecret(user, projectId, { envName: 'TOKEN', value: hidden });
    const [region, secret] = [view(created), view(createdSecret)];
    const madePlain = await h.api(user, 'PATCH', `${api}/secrets/${secret.id}`, { plain: true });
    const git = view(await h.api(user, 'POST', `${api}/secrets`, { kind: 'git', value: 'ghp_x' }));
    const gitPlain = await h.api(user, 'PATCH', `${api}/secrets/${git.id}`, { plain: true });
    const imported = await h.api(user, 'POST', `${api}/secrets/import`, {
      projectId,
      items: [
        { envName: 'DB_NAME', name: 'Database', value: 'thrively', policy: 'create', plain: true },
        { envName: 'REGION', value: 'us-east-2', policy: 'replace' },
        { envName: 'TOKEN', value: hidden, policy: 'replace', plain: false },
        { envName: 'BAD', name: 'Bad', value: 'x', policy: 'create', plain: 'yes' },
      ],
    });
    const listed = await h.api(user, 'GET', `${api}/secrets?projectId=${projectId}`);
    const log = await h.api(user, 'GET', `${api}/secrets/events?projectId=${projectId}`);

    expect([region.plain, region.value, secret.plain, secret.value]).toEqual([
      true,
      'eu-west-1',
      false,
      null,
    ]);
    expect([view(madePlain).value, gitPlain.status]).toEqual([hidden, 400]);
    const results = v.parse(v.array(SecretImportResultSchema), imported.json.results);
    expect(
      results.map((r) =>
        r.status === 'rejected'
          ? [r.envName, r.reason]
          : [r.envName, r.secret.plain, r.secret.value],
      ),
    ).toEqual([
      ['DB_NAME', true, 'thrively'],
      ['REGION', true, 'us-east-2'],
      ['TOKEN', false, null],
      ['BAD', 'Plain: Must be true or false'],
    ]);
    expect(
      v.parse(v.array(SecretViewSchema), listed.json).map(({ envName, value }) => [envName, value]),
    ).toEqual([
      ['DB_NAME', 'thrively'],
      ['REGION', 'us-east-2'],
      ['TOKEN', null],
    ]);
    const actions = v
      .parse(SecretEventPageSchema, log.json)
      .events.filter(({ envName }) => envName === 'TOKEN')
      .map(({ action }) => action);
    // the import's switch is written after its 'imported' lines, so it reads first
    expect(actions).toEqual(['made-secret', 'imported', 'made-plain', 'created']);
    // the madePlain answer is the one place the value belongs: it was plain then
    for (const res of [createdSecret, gitPlain, imported, listed, log]) {
      expect(res.text).not.toContain(hidden);
    }
  });
});

describe('testing the GitHub token', () => {
  // High tier (secrets). Bug caught: a result read wrongly from GitHub's answer, the token not sent
  // to GitHub, sent with the line break it was pasted with, or sent in the answer, the result not
  // stored or not logged, a replaced token keeping the old result, or a Test offered for a project
  // secret.
  test('stores accepted, refused or unreachable, and a replace clears it', async () => {
    const user = await h.newUser();
    const git = view(
      await h.api(user, 'POST', `${api}/secrets`, { kind: 'git', value: 'ghp_good\n' }),
    );
    const path = `${api}/secrets/${git.id}`;
    const accepted = await h.api(user, 'POST', `${path}/test`);
    await h.api(user, 'PATCH', path, { value: ' ghp_revoked\r\n' });
    const refused = view(await h.api(user, 'POST', `${path}/test`));
    const afterReplace = view(await h.api(user, 'PATCH', path, { value: 'ghp_other' }));
    const unreachable = view(await h.api(user, 'POST', `${path}/test`));
    expect([
      view(accepted).testResult,
      refused.testResult,
      afterReplace.testResult,
      unreachable.testResult,
    ]).toEqual(['accepted', 'refused', null, 'unreachable']);
    expect(accepted.text).not.toContain('ghp_good');
    expect(github.seen.slice(-3)).toEqual([
      'Bearer ghp_good',
      'Bearer ghp_revoked',
      'Bearer ghp_other',
    ]);
    const log = (await h.api(user, 'GET', `${api}/secrets/events?kind=git&limit=3`)).json.events;
    expect(log.map((e: { action: string }) => e.action)).toEqual(['tested', 'replaced', 'tested']);
    const projectId = await h.newProject(user, 'P');
    const env = view(await projectSecret(user, projectId, { envName: 'X' }));
    expect((await h.api(user, 'POST', `${api}/secrets/${env.id}/test`)).status).toBe(400);
  });

  // High tier (secrets, data integrity). Bug caught: a second Test started while one runs, or the
  // guard never released; a Test that straddles a replace stamping its result, and a 'tested'
  // line, onto the new value it never tested.
  test('runs one at a time, and a value replaced meanwhile keeps no result', async () => {
    const user = await h.newUser();
    const git = view(
      await h.api(user, 'POST', `${api}/secrets`, { kind: 'git', value: 'ghp_slow' }),
    );
    const path = `${api}/secrets/${git.id}`;
    let release: () => void = () => undefined;
    github.hold = new Promise((resolve) => {
      release = resolve;
    });
    const asked = new Promise<void>((resolve) => {
      github.asked = resolve;
    });
    const slow = h.api(user, 'POST', `${path}/test`);
    await asked;
    github.asked = () => undefined;
    const second = await h.api(user, 'POST', `${path}/test`);
    expect([second.status, second.json.error]).toEqual([
      409,
      'A Test of the GitHub token is already running. Wait for its result.',
    ]);
    expect((await h.api(user, 'PATCH', path, { value: 'ghp_good' })).status).toBe(200);
    release();
    const straddled = await slow;
    expect([straddled.status, view(straddled).testResult]).toEqual([200, null]);
    const log = (await h.api(user, 'GET', `${api}/secrets/events?kind=git`)).json.events;
    expect(log.map((e: { action: string }) => e.action)).toEqual(['replaced', 'created']);
    expect(view(await h.api(user, 'POST', `${path}/test`)).testResult).toBe('accepted');
  });
});

describe('a sealed value', () => {
  // High tier (secrets). Bug caught: a value copied onto another row (its ciphertext, nonce and key
  // version moved by someone with database access) opening there, under another id of the same
  // user or under another user, so a token reaches an agent or a clone it was never saved for.
  test.each([
    ['another row of the same user', false],
    ["a row of another user's", true],
  ])('copied onto %s does not open', async (_case, otherUser) => {
    const { default: Secret } = await import('../database/models/Secret');
    const { SecretOpenError } = await import('../modules/secrets/crypto');
    const owner = await h.newUser();
    const target = otherUser ? await h.newUser() : owner;
    const projectId = await h.newProject(owner, 'From');
    const targetProject = otherUser ? await h.newProject(target, 'To') : projectId;
    const source = view(await projectSecret(owner, projectId, { envName: 'SOURCE', value: 'v1' }));
    const copy = view(await projectSecret(target, targetProject, { envName: 'COPY', value: 'v2' }));
    const sealed = await Secret.findByPk(source.id);
    if (sealed === null) throw new Error('The source secret is gone');
    const { ciphertext, nonce, keyVersion } = sealed;
    await Secret.update({ ciphertext, nonce, keyVersion }, { where: { id: copy.id } });
    const opened = await store.readSecret(target, copy.id).catch((error: unknown) => error);
    expect(opened).toBeInstanceOf(SecretOpenError);
    expect(await store.readSecret(owner, source.id)).toBe('v1');
  });
});

describe('the change log', () => {
  // Medium tier. Bug caught: a page out of order, a cursor that repeats or skips a line, or a last
  // page that still offers a next one.
  test('pages newest first with a cursor', async () => {
    const user = await h.newUser();
    const projectId = await h.newProject(user, 'P');
    for (const envName of ['A1', 'A2', 'A3']) await projectSecret(user, projectId, { envName });
    const first = v.parse(
      SecretEventPageSchema,
      (await h.api(user, 'GET', `${api}/secrets/events?limit=2`)).json,
    );
    const second = v.parse(
      SecretEventPageSchema,
      (await h.api(user, 'GET', `${api}/secrets/events?limit=2&before=${first.nextBefore}`)).json,
    );
    expect([...first.events, ...second.events].map(({ envName }) => envName)).toEqual([
      'A3',
      'A2',
      'A1',
    ]);
    expect(second.nextBefore).toBeNull();
    expect((await h.api(user, 'GET', `${api}/secrets/events?limit=0`)).status).toBe(400);
  });
});
