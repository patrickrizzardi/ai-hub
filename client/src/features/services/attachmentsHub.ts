import * as v from 'valibot';

import type {
  AttachInput,
  AttachmentEditResult,
  AttachmentPatch,
  AttachmentView,
  AttachPreview,
  EnvEntryView,
  EnvValueKind,
  ServiceVariableView,
  ServicesErrorCode,
} from '@shared/validation/ServiceAttachment';
import {
  AttachInputSchema,
  AttachmentPatchSchema,
  envValueKinds,
} from '@shared/validation/ServiceAttachment';
import type { ServiceInstanceView, ServicesView } from '@shared/validation/Services';

/*
 * The hub's service attachment routes for the flow tests (server/transport/http/services.ts), kept
 * in memory and answering the way the server does: a request is read with the shared schema, a name
 * the server refuses comes back as a 409 with its code and the field's path, an edit that drops a
 * database a variable still carries is `databaseCarried`, and nothing that holds the instance's
 * sessions can be dropped or removed. The Projects and Secrets test servers add it to their own.
 */

const stamp = '2026-10-21T12:00:00.000Z';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const refuse = (
  status: number,
  code: ServicesErrorCode,
  error: string,
  issues: Array<{ path: string; message: string }> = [],
): Response => json({ error, code, issues }, status);

const defaults: Record<EnvValueKind, string> = {
  host: 'DB_HOST',
  port: 'DB_PORT',
  user: 'DB_USER',
  password: 'DB_PASSWORD',
  database: 'DB_NAME',
  url: 'DATABASE_URL',
};

const slug = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '_');

/** What a variable reads in a session, the way the server previews it (the password is masked). */
const previewOf = (
  carries: EnvValueKind,
  user: string,
  database: string | null,
  scope: 'project' | 'session',
): string | null => {
  const shown = database === null ? '' : `${database}${scope === 'session' ? '_s…' : ''}`;
  const previews: Record<EnvValueKind, string | null> = {
    host: '127.0.0.1',
    port: '5432',
    user,
    password: null,
    database: shown,
    url: `postgresql://${user}:••••@127.0.0.1:5432/${shown}`,
  };
  return previews[carries];
};

export const instance = (
  id: number,
  projectId: number,
  over: Partial<ServiceInstanceView> = {},
): ServiceInstanceView => ({
  id,
  service: 'postgres',
  version: '17',
  projectId,
  port: 41530 + id,
  state: 'running',
  failure: null,
  memoryMb: 512,
  leases: 0,
  idleStopAt: null,
  createdAt: stamp,
  updatedAt: stamp,
  startedAt: stamp,
  wipedAt: null,
  ...over,
});

/** A Postgres attachment with its six default variables, as GET /service-attachments lists it. */
export const postgresAttachment = ({
  id,
  projectId,
  projectName,
  databases,
  scope = 'project',
  sessions = [],
  failure = null,
  failureKind = failure === null ? null : 'provision',
  extras = [],
  version = '17',
}: {
  readonly id: number;
  readonly projectId: number;
  readonly projectName: string;
  readonly databases: ReadonlyArray<string>;
  readonly scope?: 'project' | 'session';
  readonly sessions?: ReadonlyArray<string>;
  readonly failure?: string | null;
  readonly failureKind?: AttachmentView['failureKind'];
  /** Extra variables: [envName, carries, database, label]. */
  readonly extras?: ReadonlyArray<readonly [string, EnvValueKind, string | null, string | null]>;
  readonly version?: string;
}): AttachmentView => {
  const user = `hub_p${projectId}`;
  const first = databases[0] ?? null;
  const entry = (
    index: number,
    fields: Pick<EnvEntryView, 'envName' | 'carries' | 'database' | 'isDefault' | 'label'>,
  ): EnvEntryView => ({
    id: id * 100 + index,
    ...fields,
    preview: previewOf(fields.carries, user, fields.database, scope),
  });
  return {
    id,
    projectId,
    projectName,
    service: 'postgres',
    label: 'Postgres',
    version,
    isolation: 'instance-per-project',
    scope,
    user,
    databases: [...databases],
    env: [
      ...envValueKinds.map((carries, index) =>
        entry(index, {
          envName: defaults[carries],
          carries,
          database: carries === 'database' || carries === 'url' ? first : null,
          isDefault: true,
          label: null,
        }),
      ),
      ...extras.map(([envName, carries, database, label], index) =>
        entry(10 + index, { envName, carries, database, isDefault: false, label }),
      ),
    ],
    notes: [],
    instance: instance(id, projectId, { version, leases: sessions.length }),
    sessionsUsing: sessions.map((name, index) => ({ id: `s${id}-${index}`, name })),
    failure,
    failureKind,
    lastUsedAt: null,
    createdAt: stamp,
    updatedAt: stamp,
  };
};

export interface AttachmentsSeed {
  readonly attachments?: ReadonlyArray<AttachmentView>;
  /** The projects' names by id, for a new attachment's default database and the lists. */
  readonly projects?: Readonly<Record<number, string>>;
  /** Database names another project holds on the shared server: attaching one is refused. */
  readonly taken?: ReadonlyArray<string>;
  /** Dragonfly is in the catalog too, switched off. */
  readonly dragonflyOff?: boolean;
  /**
   * A password-looking string the hub puts in fields the contract does not have (`password`,
   * `secret`, `value`, `connectionString`) on every attachment, variable, preview and edit answer,
   * to show nothing on screen reads a field it was not given.
   */
  readonly leak?: string;
}

export interface AttachmentsHub {
  /** Answers one request, or undefined for a route that is not an attachment route. */
  readonly route: (method: string, url: URL, body: unknown) => Response | undefined;
  readonly attachments: () => ReadonlyArray<AttachmentView>;
}

const servicesView = (dragonflyOff: boolean): ServicesView => {
  const setting = (
    service: string,
    label: string,
    isolation: 'instance-per-project' | 'shared-instance',
    versions: Array<string>,
  ): ServicesView['services'][number] => ({
    service,
    label,
    isolation,
    repository: service,
    enabled: { value: true, source: 'stored', stored: true, fallback: false },
    allowedVersions: { value: versions, source: 'stored', stored: versions, fallback: versions },
    updatedAt: stamp,
  });
  return {
    idleMinutes: { value: 30, source: 'default', stored: null, fallback: 30 },
    services: [
      setting('postgres', 'Postgres', 'instance-per-project', ['17', '16']),
      ...(dragonflyOff
        ? [
            {
              ...setting('dragonfly', 'Dragonfly', 'instance-per-project', ['v1.34']),
              enabled: { value: false, source: 'stored' as const, stored: false, fallback: false },
            },
          ]
        : []),
    ],
    updatedAt: stamp,
  };
};

/** `body` with the fields no answer should carry added to every object in it. */
const leaking = (body: unknown, leak: string): unknown => {
  if (Array.isArray(body)) {
    return body.map((item) => leaking(item, leak));
  }
  if (typeof body === 'object' && body !== null) {
    return {
      ...Object.fromEntries(Object.entries(body).map(([key, item]) => [key, leaking(item, leak)])),
      password: leak,
      secret: leak,
      value: leak,
      connectionString: `postgresql://hub:${leak}@db/app`,
    };
  }
  return body;
};

const variableOf = (attachment: AttachmentView, entry: EnvEntryView): ServiceVariableView => ({
  source: 'service',
  id: entry.id,
  projectId: attachment.projectId,
  envName: entry.envName,
  label: entry.label,
  carries: entry.carries,
  database: entry.database,
  isDefault: entry.isDefault,
  preview: entry.preview,
  attachment: {
    id: attachment.id,
    service: attachment.service,
    label: attachment.label,
    version: attachment.version,
    scope: attachment.scope,
  },
  lastUsedAt: attachment.lastUsedAt,
  createdAt: attachment.createdAt,
  updatedAt: attachment.updatedAt,
});

/** The preview's refusal of one variable name: one the sandbox owns, or one the project has. */
const envRefusal = (
  envName: string,
  holder: AttachmentView | undefined,
): { code: ServicesErrorCode; message: string } | null => {
  if (envName === 'PATH') {
    return { code: 'envNameReserved', message: 'PATH is a name the sandbox owns.' };
  }
  return holder === undefined
    ? null
    : {
        code: 'envNameAttachment',
        message: `${envName} is already a variable of ${holder.label} ${holder.version} in ${holder.projectName}.`,
      };
};

/**
 * The refusal of a patch's removeDatabases, as attachmentEdit.ts removalRefusals: a name listed
 * twice, one the attachment lacks, its first, and one a variable still carries after the patch (an
 * entry it keeps, or an extra it adds); null when there is none.
 */
const removalRefusal = (found: AttachmentView, patch: AttachmentPatch): Response | null => {
  const removing = patch.removeDatabases ?? [];
  const dropEntries = new Set(patch.remove ?? []);
  for (const [index, name] of removing.entries()) {
    // as attachmentEdit.ts removalRefusals: a name listed twice, one the attachment lacks, its first
    if (removing.indexOf(name) !== index) {
      return refuse(400, 'databaseFixed', `"${name}" is listed twice`, [
        { path: `removeDatabases.${index}`, message: `"${name}" is listed twice` },
      ]);
    }
    if (name === found.databases[0] || !found.databases.includes(name)) {
      return refuse(400, 'databaseFixed', `"${name}" cannot be removed`, [
        { path: `removeDatabases.${index}`, message: `"${name}" cannot be removed` },
      ]);
    }
    // an entry the patch keeps, or an extra it adds, that names the database
    const carriers = [
      ...found.env
        .filter((entry) => entry.database === name && !dropEntries.has(entry.id))
        .map((entry) => entry.envName),
      ...(patch.add ?? [])
        .filter(
          (extra) =>
            (extra.carries === 'database' || extra.carries === 'url') &&
            (extra.database ?? found.databases[0]) === name,
        )
        .map((extra) => extra.envName),
    ];
    if (carriers.length > 0) {
      const message = `${carriers.join(', ')} still carries "${name}"; point it at another database or remove it first`;
      return refuse(409, 'databaseCarried', message, [
        { path: `removeDatabases.${index}`, message },
      ]);
    }
  }
  return null;
};

export const attachmentsHub = (seed: AttachmentsSeed = {}): AttachmentsHub => {
  let held: Array<AttachmentView> = [...(seed.attachments ?? [])];
  let nextId = Math.max(0, ...held.map((attachment) => attachment.id)) + 100;
  const names = seed.projects ?? {};
  const taken = new Set(seed.taken ?? []);
  const reply = (body: unknown, status = 200): Response =>
    json(seed.leak === undefined ? body : leaking(body, seed.leak), status);
  const attachmentAt = (id: number): AttachmentView | undefined =>
    held.find((attachment) => attachment.id === id);

  const preview = (projectId: number, input: AttachInput): AttachPreview => {
    const databases = input.databases ?? [slug(names[projectId] ?? 'project')];
    const user = `hub_p${projectId}`;
    const version = input.version ?? '17';
    const already = held.some(
      (attachment) =>
        attachment.projectId === projectId &&
        attachment.service === input.service &&
        attachment.version === version,
    );
    return {
      service: input.service,
      label: 'Postgres',
      version,
      isolation: 'instance-per-project',
      scope: input.scope,
      user,
      sharedWith: [],
      leftoverCheck: 'done',
      refusal: already
        ? {
            code: 'alreadyAttached',
            message: `${names[projectId] ?? 'The project'} already attaches Postgres ${version}.`,
          }
        : null,
      databases: databases.map((name) => ({
        name,
        refusal: taken.has(name)
          ? {
              code: 'databaseNameCollides',
              message: `"${name}" is in use by another project's database on this server.`,
            }
          : null,
      })),
      env: envValueKinds.map((carries) => {
        const envName = input.env[carries] ?? defaults[carries];
        // as attachmentPlan.ts: a name another attachment of the project already gives
        const holder = held.find(
          (attachment) =>
            attachment.projectId === projectId &&
            attachment.env.some((entry) => entry.envName === envName),
        );
        return {
          carries,
          envName,
          preview: previewOf(
            carries,
            user,
            carries === 'database' || carries === 'url' ? (databases[0] ?? null) : null,
            input.scope,
          ),
          refusal: envRefusal(envName, holder),
        };
      }),
      notes: [],
    };
  };

  const attach = (projectId: number, body: unknown): Response => {
    const parsed = v.safeParse(AttachInputSchema, body);
    if (!parsed.success) {
      return json({ error: 'Invalid input', issues: [] }, 400);
    }
    const made = preview(projectId, parsed.output);
    if (made.refusal !== null) {
      return refuse(409, made.refusal.code, made.refusal.message);
    }
    const bad = made.databases.findIndex((database) => database.refusal !== null);
    const named = made.databases[bad]?.refusal;
    if (named !== undefined && named !== null) {
      return refuse(409, named.code, named.message, [
        { path: `databases.${bad}`, message: named.message },
      ]);
    }
    const badName = made.env.find((entry) => entry.refusal !== null);
    if (badName?.refusal !== undefined && badName.refusal !== null) {
      return refuse(409, badName.refusal.code, badName.refusal.message, [
        { path: `env.${badName.carries}`, message: badName.refusal.message },
      ]);
    }
    const created = postgresAttachment({
      id: nextId,
      projectId,
      projectName: names[projectId] ?? 'Project',
      databases: made.databases.map(({ name }) => name),
      scope: made.scope,
      version: made.version,
    });
    nextId += 100;
    const renamed: AttachmentView = {
      ...created,
      env: created.env.map((entry) => ({
        ...entry,
        envName: parsed.output.env[entry.carries] ?? entry.envName,
      })),
    };
    held = [...held, renamed];
    return reply(renamed, 201);
  };

  const edit = (id: number, body: unknown): Response => {
    const parsed = v.safeParse(AttachmentPatchSchema, body);
    const found = attachmentAt(id);
    if (!parsed.success) {
      return json({ error: 'Invalid input', issues: [] }, 400);
    }
    if (found === undefined) {
      return json({ error: 'No such service attachment' }, 404);
    }
    const patch = parsed.output;
    const removing = patch.removeDatabases ?? [];
    if (removing.length > 0 && found.sessionsUsing.length > 0) {
      return refuse(
        409,
        'attachmentInUse',
        `A ${found.projectName} session is using ${found.label}; try again when it ends.`,
      );
    }
    const dropEntries = new Set(patch.remove ?? []);
    const removal = removalRefusal(found, patch);
    if (removal !== null) {
      return removal;
    }
    for (const [index, add] of (patch.add ?? []).entries()) {
      if (found.env.some((entry) => entry.envName === add.envName)) {
        const message = `${add.envName} is already one of this attachment's variables`;
        return refuse(409, 'envNameAttachment', message, [
          { path: `add.${index}.envName`, message },
        ]);
      }
    }
    for (const [index, rename] of (patch.rename ?? []).entries()) {
      if (found.env.some((entry) => entry.id !== rename.id && entry.envName === rename.envName)) {
        const message = `${rename.envName} is already one of this attachment's variables`;
        return refuse(409, 'envNameAttachment', message, [{ path: `rename.${index}`, message }]);
      }
    }
    const databases = [
      ...found.databases.filter((name) => !removing.includes(name)),
      ...(patch.addDatabases ?? []),
    ];
    const first = databases[0] ?? null;
    let nextEntry = Math.max(...found.env.map((entry) => entry.id)) + 1;
    const env: Array<EnvEntryView> = [
      ...found.env
        .filter((entry) => !dropEntries.has(entry.id))
        .map((entry) => ({
          ...entry,
          envName: patch.rename?.find((rename) => rename.id === entry.id)?.envName ?? entry.envName,
        })),
      ...(patch.add ?? []).map((add): EnvEntryView => {
        const database =
          add.carries === 'database' || add.carries === 'url' ? (add.database ?? first) : null;
        return {
          id: nextEntry++,
          envName: add.envName,
          carries: add.carries,
          database,
          isDefault: false,
          label: add.label ?? null,
          preview: previewOf(add.carries, found.user, database, found.scope),
        };
      }),
    ];
    const edited: AttachmentView = {
      ...found,
      databases,
      env,
      updatedAt: new Date(Date.parse(found.updatedAt) + 60_000).toISOString(),
    };
    held = held.map((attachment) => (attachment.id === id ? edited : attachment));
    const result: AttachmentEditResult = {
      ...edited,
      dropped: removing.flatMap((name) => [name, `${name}_ci`]),
    };
    return reply(result);
  };

  const detach = (id: number): Response => {
    const found = attachmentAt(id);
    if (found === undefined) {
      return json({ error: 'No such service attachment' }, 404);
    }
    if (found.sessionsUsing.length > 0) {
      return refuse(
        409,
        'attachmentInUse',
        `A ${found.projectName} session is using ${found.label}; remove it when it ends.`,
      );
    }
    held = held.filter((attachment) => attachment.id !== id);
    return json({
      id,
      projectId: found.projectId,
      databases: found.databases,
      user: found.user,
      variables: found.env.map((entry) => entry.envName),
      instanceRemoved: true,
    });
  };

  return {
    attachments: () => held,
    route: (method, url, body) => {
      const path = url.pathname.replace(/^\/api\/v1/, '');
      if (method === 'GET' && path === '/services') {
        return json(servicesView(seed.dragonflyOff === true));
      }
      if (method === 'GET' && path === '/service-attachments') return reply(held);
      if (method === 'GET' && path === '/secrets/service-variables') {
        return reply(
          held.flatMap((attachment) =>
            attachment.env.map((entry) => variableOf(attachment, entry)),
          ),
        );
      }
      const own = /^\/projects\/(\d+)\/service-attachments(\/preview)?$/.exec(path);
      if (method === 'POST' && own?.[1] !== undefined) {
        const projectId = Number(own[1]);
        if (own[2] === undefined) return attach(projectId, body);
        const parsed = v.safeParse(AttachInputSchema, body);
        return parsed.success
          ? reply(preview(projectId, parsed.output))
          : json({ error: 'Invalid input', issues: [] }, 400);
      }
      const one = /^\/service-attachments\/(\d+)$/.exec(path);
      if (one?.[1] === undefined) return undefined;
      if (method === 'PATCH') return edit(Number(one[1]), body);
      return method === 'DELETE' ? detach(Number(one[1])) : undefined;
    },
  };
};
