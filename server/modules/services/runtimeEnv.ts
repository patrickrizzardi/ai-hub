import ServiceAttachment from '../../database/models/ServiceAttachment';
import Session from '../../database/models/Session';
import type { ServiceRoute } from '../sandbox/egress';
import type { RedactionEntry } from '../secrets/redact';
import { createRedactor } from '../secrets/redact';
import type { Attachments, Loaded, RuntimeEnvOptions } from './attachments';
import { holderOf, reservedOn } from './attachments';
import { holdersFor, loadAll, passwordsOf, SESSION_HOLDER } from './attachmentRows';
import { publishViews } from './attachmentViews';
import type { ServiceDefinition } from './definition';
import { ServicesError } from './errors';
import type { Lease } from './keeper';
import { SESSION_TAG_LENGTH, sessionDatabase, sessionTag } from './names';
import { allocateSandboxPorts, checkRoute } from './sandboxPorts';

/*
 * projectRuntimeEnv (docs/services.md, "Instances, leases and the one door"): what a launch of
 * something that uses a project's services gets from them, for an agent's sandbox (claude/execute.ts
 * hands `env` to the agent, `routes` to confinedSpawn's `services`, `secretsForRedaction` to its
 * redactor) or for a process in the hub (a terminal, with no agent and no sandbox). The project's
 * typed secrets are not here: the secrets store gives those (secrets/store.ts projectEnvironment).
 *
 * In order: a lease on every attachment's instance, taken under the attachments' project lock so a
 * removal either finishes first or sees the lease and refuses; every instance started at once
 * (ensureRunning, the one door); for a session-scoped attachment the session's own copies of its
 * databases (names.ts sessionDatabase), made on the service; then each variable resolved for the
 * consumer:
 *   sandbox  host 127.0.0.1, port the instance's sandbox port for this launch (sandboxPorts.ts),
 *            and one route per instance from that port to the services host and its published
 *            port, each checked against the services host and the instance port range
 *   hub      the services host and the published port; no routes
 * Every password is in secretsForRedaction, labelled with its variable, and so is every other value
 * that holds one (a URL), under its own variable, so it is scrubbed whole. The leases are the
 * caller's to heartbeat while the launch runs (keeper.ts LEASE_HEARTBEAT_MS) and to release when it
 * ends (release); a failure on the way releases them itself. A session keeps its copies between
 * turns; a launch of a project with a session-scoped attachment drops the copies of the sessions
 * that are over (sweepSessionDatabases).
 */

export interface RuntimeEnv {
  env: Record<string, string>;
  secretsForRedaction: Array<RedactionEntry>;
  routes: Array<ServiceRoute>;
  // instance id -> its port inside the sandbox for this launch (empty for the hub consumer)
  sandboxPorts: Map<number, number>;
  // per attachment id, what its client libraries need to be told
  notes: Map<number, Array<string>>;
  leases: Array<Lease>;
  // renews every lease; false when one had already expired
  heartbeat: () => boolean;
  release: () => void;
}

const SANDBOX_HOST = '127.0.0.1';

// The databases a session-scoped attachment uses in this session, or its own for a project one.
const databasesFor = (loaded: Loaded, sessionId: string | null): Map<number, string> => {
  const { attachment, databases } = loaded;
  if (attachment.scope === 'project') return new Map(databases.map(({ id, name }) => [id, name]));
  if (sessionId === null) {
    throw new ServicesError(
      `The ${attachment.service} ${attachment.version} attachment makes a database per session, and this launch has no session`,
      'invalid',
    );
  }
  return new Map(databases.map(({ id, name }) => [id, sessionDatabase(name, sessionId)]));
};

/*
 * One attachment's variables at an address, and what the redactor takes from them: the password
 * under the variable that carries it (else the service's name for it), and each other value that
 * holds the password (a URL) whole under its own variable.
 */
const variablesOf = (
  { attachment, entries }: Loaded,
  definition: ServiceDefinition,
  {
    address,
    names,
    password,
  }: {
    address: { host: string; port: number; version: string };
    names: Map<number, string>;
    password: string;
  },
): { env: Record<string, string>; redaction: Array<RedactionEntry> } => {
  const env: Record<string, string> = {};
  const redaction: Array<RedactionEntry> = [];
  const first = [...names.values()][0] ?? '';
  for (const entry of entries) {
    const database = entry.databaseId === null ? first : (names.get(entry.databaseId) ?? first);
    const values = definition.exposedValues(address, {
      user: attachment.dbUser,
      password,
      database,
    });
    const value = String(values[entry.carries]);
    env[entry.envName] = value;
    if (entry.carries !== 'password' && value.includes(password)) {
      redaction.push({ label: entry.envName, value });
    }
  }
  const label =
    entries.find(({ carries }) => carries === 'password')?.envName ??
    `${definition.label} ${attachment.version} password`;
  redaction.push({ label, value: password });
  return { env, redaction };
};

export interface RuntimeEnvs {
  projectRuntimeEnv: (projectId: number, options: RuntimeEnvOptions) => Promise<RuntimeEnv>;
  // drops the copies of the project's sessions that are over (see below); never rejects for a
  // service that fails, only for the database
  sweepSessionDatabases: (projectId: number) => Promise<void>;
}

// the 12 hex characters a session copy's name ends in (names.ts sessionTag)
const SESSION_TAG = new RegExp(`^[0-9a-f]{${SESSION_TAG_LENGTH}}$`);

export const createRuntimeEnv = (attachments: Attachments): RuntimeEnvs => {
  const { ctx } = attachments;
  const { instances, registry, withProject } = ctx;
  const loadProject = async (projectId: number): Promise<Array<Loaded>> => loadAll({ projectId });
  const passwords = passwordsOf;
  const publish = async (rows: ReadonlyArray<Loaded>): Promise<void> => publishViews(ctx, rows);

  // Makes a session-scoped attachment's session databases on its (started) instance.
  const provisionSession = async (
    loaded: Loaded,
    names: ReadonlyArray<string>,
    password: string,
  ): Promise<void> => {
    const { attachment } = loaded;
    const definition = registry.get(attachment.service);
    for (const name of names) {
      if (!definition.namePattern.test(name)) {
        throw new ServicesError(
          `${definition.label} cannot use the session database "${name}"`,
          'invalid',
        );
      }
    }
    const admin = await instances.adminTarget(attachment.instanceId);
    const others = await reservedOn(attachment.instanceId, attachment.id);
    const scrub = createRedactor([
      { label: 'admin password', value: admin.password },
      { label: 'password', value: password },
    ]).text;
    try {
      await definition.provision(admin, {
        user: attachment.dbUser,
        password,
        databases: names,
        reserved: others,
      });
    } catch (error) {
      throw new ServicesError(
        `${definition.label} would not make this session's databases: ${scrub(error instanceof Error ? error.message : String(error))}`,
        'conflict',
        'provisionFailed',
      );
    }
  };

  // The tags of the sessions whose copies on this instance stay: the project's sessions that are
  // not retired, and every session holding a lease on it for the project now (one that is running,
  // retired or moved to another project meanwhile).
  const liveTags = async (projectId: number, instanceId: number): Promise<Set<string>> => {
    const leased = holdersFor(instances.leaseHolders(instanceId), projectId).flatMap((who) => {
      const match = SESSION_HOLDER.exec(who);
      return match?.[1] === undefined ? [] : [match[1]];
    });
    const kept = await Session.findAll({
      where: { projectId, retired: false },
      attributes: ['id'],
    });
    return new Set([...leased, ...kept.map(({ id }) => id)].map((id) => sessionTag(id)));
  };

  /*
   * Drops the session copies whose session is over: on each running instance of the project's
   * session-scoped attachments, every database named `<one of its databases>_s<12 hex>` whose tag
   * is no live session's (liveTags). Run by every launch of a project with such an attachment, so a
   * session that was retired or moved to another project loses its copies at the project's next
   * launch, whatever happened in between (a hub crash, a service that was down). Under the
   * project's lock, which every launch takes its leases under, and the server's list is read before
   * the sessions: a copy on the list was made by a launch whose session row and lease came first,
   * so it is never taken for a dead one. A stopped instance is not started for it, and a failure
   * is logged, never thrown: the launch that ran it goes on.
   */
  const sweepSessionDatabases = async (projectId: number): Promise<void> =>
    withProject(projectId, async () => {
      const rows = (await loadProject(projectId)).filter(
        ({ attachment, databases }) => attachment.scope === 'session' && databases.length > 0,
      );
      for (const { attachment, databases } of rows) {
        const definition = registry.get(attachment.service);
        try {
          if ((await instances.find(attachment.instanceId)).state !== 'running') continue;
          const admin = await instances.adminTarget(attachment.instanceId);
          const onServer = await definition.listDatabases(admin);
          const live = await liveTags(projectId, attachment.instanceId);
          const dead = onServer.filter((name) =>
            databases.some(({ name: base }) => {
              const tag = name.slice(base.length + 2);
              return name.startsWith(`${base}_s`) && SESSION_TAG.test(tag) && !live.has(tag);
            }),
          );
          if (dead.length === 0) continue;
          await definition.dropDatabases(admin, {
            user: attachment.dbUser,
            databases: dead,
            reserved: await reservedOn(attachment.instanceId, attachment.id),
          });
        } catch (error) {
          console.error(
            `Dropping ended sessions' databases on ${definition.label} ${attachment.version} failed`,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    });

  // What a launch leaves behind: each attachment's lastUsedAt, pushed, and the ended sessions'
  // copies dropped (a failure there is logged; the launch goes on).
  const afterLaunch = async (projectId: number, rows: ReadonlyArray<Loaded>): Promise<void> => {
    if (rows.length === 0) return;
    await ServiceAttachment.update(
      { lastUsedAt: new Date() },
      { where: { id: rows.map(({ attachment }) => attachment.id) }, silent: true },
    );
    await publish(await loadProject(projectId));
    if (!rows.some(({ attachment }) => attachment.scope === 'session')) return;
    await sweepSessionDatabases(projectId).catch((error: unknown) => {
      console.error(`Sweeping project ${projectId}'s ended sessions' databases failed`, error);
    });
  };

  const projectRuntimeEnv = async (
    projectId: number,
    { consumer, sessionId }: RuntimeEnvOptions,
  ): Promise<RuntimeEnv> => {
    const holder = holderOf(projectId, sessionId === null ? consumer : `session:${sessionId}`);
    const { rows, leases } = await withProject(projectId, async () => {
      const loaded = await loadProject(projectId);
      return {
        rows: loaded,
        leases: loaded.map(({ attachment }) =>
          instances.acquireLease(attachment.instanceId, holder),
        ),
      };
    });
    const release = (): void => {
      for (const lease of leases) lease.release();
    };
    try {
      const started = await Promise.all(
        rows.map(async ({ attachment }) => instances.ensureRunning(attachment.instanceId)),
      );
      const found = await passwords(rows);
      const ports =
        consumer === 'sandbox'
          ? allocateSandboxPorts(
              rows.map(({ attachment }) => ({
                instanceId: attachment.instanceId,
                preferred: registry.get(attachment.service).containerPort,
              })),
            )
          : new Map<number, number>();
      const env: Record<string, string> = {};
      const secretsForRedaction: Array<RedactionEntry> = [];
      const routes: Array<ServiceRoute> = [];
      const notes = new Map<number, Array<string>>();
      for (const [index, loaded] of rows.entries()) {
        const { attachment } = loaded;
        const definition = registry.get(attachment.service);
        const instance = started[index];
        const password = found.get(attachment.secretId);
        if (instance === undefined || password === undefined) {
          throw new ServicesError(
            `The password of the ${definition.label} ${attachment.version} attachment will not open with the hub's key; remove it and attach again`,
            'conflict',
          );
        }
        const names = databasesFor(loaded, sessionId);
        if (attachment.scope === 'session') {
          await provisionSession(loaded, [...names.values()], password);
        }
        const sandboxPort = ports.get(attachment.instanceId);
        if (consumer === 'sandbox' && sandboxPort !== undefined) {
          routes.push(
            checkRoute(
              { sandboxPort, target: { host: instances.host, port: instance.port } },
              { host: instances.host, portRange: instances.portRange },
            ),
          );
        }
        const address =
          consumer === 'sandbox'
            ? { host: SANDBOX_HOST, port: sandboxPort ?? 0, version: attachment.version }
            : { host: instances.host, port: instance.port, version: attachment.version };
        const resolved = variablesOf(loaded, definition, { address, names, password });
        Object.assign(env, resolved.env);
        secretsForRedaction.push(...resolved.redaction);
        notes.set(attachment.id, definition.notes(attachment.version));
      }
      await afterLaunch(projectId, rows);
      return {
        env,
        secretsForRedaction,
        routes,
        sandboxPorts: ports,
        notes,
        leases,
        heartbeat: () => leases.map((lease) => lease.heartbeat()).every(Boolean),
        release,
      };
    } catch (error) {
      release();
      throw error;
    }
  };

  return { projectRuntimeEnv, sweepSessionDatabases };
};
