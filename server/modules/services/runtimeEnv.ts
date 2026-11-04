import ServiceAttachment from '../../database/models/ServiceAttachment';
import type { ServiceRoute } from '../sandbox/egress';
import type { RedactionEntry } from '../secrets/redact';
import { createRedactor } from '../secrets/redact';
import type { Attachments, Loaded, RuntimeEnvOptions } from './attachments';
import { holderOf, reservedOn } from './attachments';
import { loadAll, passwordsOf } from './attachmentRows';
import { publishViews } from './attachmentViews';
import { ServicesError } from './errors';
import type { Lease } from './keeper';
import { sessionDatabase } from './names';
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
 * Every password is in secretsForRedaction, labelled with its variable. The leases are the caller's
 * to heartbeat while the launch runs and to release when it ends (release); a failure on the way
 * releases them itself. dropSessionDatabases drops this session's copies, for when the session ends
 * (not each launch: a session keeps its data between turns).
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
  heartbeat: () => void;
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

export interface RuntimeEnvs {
  projectRuntimeEnv: (projectId: number, options: RuntimeEnvOptions) => Promise<RuntimeEnv>;
  dropSessionDatabases: (projectId: number, sessionId: string) => Promise<void>;
}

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
        const { attachment, entries } = loaded;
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
        const first = [...names.values()][0] ?? '';
        for (const entry of entries) {
          const database =
            entry.databaseId === null ? first : (names.get(entry.databaseId) ?? first);
          const values = definition.exposedValues(address, {
            user: attachment.dbUser,
            password,
            database,
          });
          env[entry.envName] = String(values[entry.carries]);
        }
        const label =
          entries.find(({ carries }) => carries === 'password')?.envName ??
          `${definition.label} ${attachment.version} password`;
        secretsForRedaction.push({ label, value: password });
        notes.set(attachment.id, definition.notes(attachment.version));
      }
      if (rows.length > 0) {
        await ServiceAttachment.update(
          { lastUsedAt: new Date() },
          { where: { id: rows.map(({ attachment }) => attachment.id) }, silent: true },
        );
        await publish(await loadProject(projectId));
      }
      return {
        env,
        secretsForRedaction,
        routes,
        sandboxPorts: ports,
        notes,
        leases,
        heartbeat: () => {
          for (const lease of leases) lease.heartbeat();
        },
        release,
      };
    } catch (error) {
      release();
      throw error;
    }
  };

  // Drops a session's copies of every session-scoped attachment's databases in the project, for
  // the session's end. A service that will not start or drop is logged, and the rest go on.
  const dropSessionDatabases = async (projectId: number, sessionId: string): Promise<void> => {
    const rows = (await loadProject(projectId)).filter(
      ({ attachment }) => attachment.scope === 'session',
    );
    for (const loaded of rows) {
      const { attachment } = loaded;
      const definition = registry.get(attachment.service);
      try {
        await instances.ensureRunning(attachment.instanceId);
        const admin = await instances.adminTarget(attachment.instanceId);
        await definition.dropDatabases(admin, {
          user: attachment.dbUser,
          databases: [...databasesFor(loaded, sessionId).values()],
          reserved: await reservedOn(attachment.instanceId, attachment.id),
        });
      } catch (error) {
        console.error(
          `Dropping session ${sessionId}'s databases on ${definition.label} ${attachment.version} failed`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  };

  return { projectRuntimeEnv, dropSessionDatabases };
};
