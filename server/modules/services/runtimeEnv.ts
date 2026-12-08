import ServiceAttachment from '../../database/models/ServiceAttachment';
import Session from '../../database/models/Session';
import { ENV_NAME_PATTERN, isReservedEnvName } from '../../../shared/validation/Secret';
import type { ServiceRoute } from '../sandbox/egress';
import type { RedactionEntry } from '../secrets/redact';
import type { Attachments, Loaded, RuntimeEnvOptions } from './attachments';
import { holderOf } from './attachments';
import { ensureServed, missingPassword, passwordsOf } from './attachmentProvision';
import {
  credentialsOf,
  holdersFor,
  loadAll,
  reasonOf,
  scrubberOf,
  sessionOf,
} from './attachmentRows';
import { publishViews } from './attachmentViews';
import { untilAborted } from './containers';
import { valueOf } from './definition';
import type { AdminTarget, ServiceDefinition } from './definition';
import { plainCause, ServicesError } from './errors';
import { SESSION_TAG_LENGTH, sessionDatabase, sessionTag } from './names';
import { allocateSandboxPorts, checkRoute } from './sandboxPorts';

/*
 * projectRuntimeEnv (docs/services.md, "Instances, leases and the one door"): what a launch of
 * something that uses a project's services gets from them, for an agent's sandbox (claude/execute.ts
 * hands `env` to the agent, `routes` to confinedSpawn's `services`, `secretsForRedaction` to its
 * redactor) or for a process in the hub (the consumer a terminal will use once one is built; there
 * is no caller yet, and no agent or sandbox in it), or for the owner's editor (editor/launch.ts,
 * a sandbox with no session). The project's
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
 * Each database has its own user and password (attachmentRows.ts credentialsOf): a variable that
 * names a database (a url, a database name) carries that database's user and password, and the
 * others (host, port, user, password) the first database's, the attachment's own. The admin
 * variables (adminUser, adminPassword) carry the instance's superuser: its name from the definition,
 * and its password read from the instance's container at this launch (Instances.adminTarget, the
 * daemon's inspect of the container's environment, the one place the password lives), so a wipe,
 * which makes a new container and password, reaches the next launch with no other step, and the
 * instance is the project's own, so a launch never carries another project's admin. Every password
 * of the attachment, the admin's included whether or not a variable carries it, is in
 * secretsForRedaction, the one a password variable carries labelled with it, and so is every other
 * value that holds one (a URL), under its own variable, so it is scrubbed whole. A variable whose name is
 * reserved now (a name a later reserved list took, shared/validation/Secret.ts) is left out and
 * logged, as the typed secrets' are. The leases are beaten from the moment they are taken until
 * release (keeper.ts hold), so a start that takes minutes keeps them; release is the caller's, when
 * the launch ends, and a failure or an abort (options.signal) on the way releases them itself. An
 * abort ends every wait at once (for the project's lock, the starts, a broken attachment's retry, a
 * session's copies, the sweep), and one that comes before the leases are taken takes none.
 * Every attachment is provisioned again (attachmentProvision.ts ensureServed: its users exist and
 * each database is its own user's), and one that cannot be made fails the launch with its reason
 * (attachmentBroken). A launch with no session (the owner's editor, a terminal once built) leaves
 * its project's session-scoped attachments out: no variable, no lease, no copies, and each is
 * named in `skipped` for the caller to say so; databasesFor's sessionScopeNeedsSession is the
 * guard that this filter keeps unreachable. A session keeps its copies
 * between turns; a launch of a project with a session-scoped attachment drops the copies of the
 * sessions that are over (sweepSessionDatabases), awaited, under the project's lock its correctness
 * rests on, each admin connection within its deadline (definition.ts ADMIN_WORK_MS).
 */

export interface RuntimeEnv {
  env: Record<string, string>;
  secretsForRedaction: Array<RedactionEntry>;
  routes: Array<ServiceRoute>;
  // per attachment id, what its client libraries need to be told
  notes: Map<number, Array<string>>;
  // the session-scoped attachments a launch with no session left out (no env, no lease), so its
  // caller can say so; empty for a launch with a session
  skipped: Array<{ id: number; service: string; version: string }>;
  // ends the launch's leases, once; never throws
  release: () => void;
}

const SANDBOX_HOST = '127.0.0.1';

// The databases a session-scoped attachment uses in this session, or its own for a project one.
export const databasesFor = (loaded: Loaded, sessionId: string | null): Map<number, string> => {
  const { attachment, databases } = loaded;
  if (attachment.scope === 'project') return new Map(databases.map(({ id, name }) => [id, name]));
  if (sessionId === null) {
    throw new ServicesError(
      `The ${attachment.service} ${attachment.version} attachment makes a database per session, and this launch has no session to make it for. Attach the service with project scope to use it from here.`,
      'invalid',
      'sessionScopeNeedsSession',
    );
  }
  return new Map(databases.map(({ id, name }) => [id, sessionDatabase(name, sessionId)]));
};

/*
 * One attachment's variables at an address, and what the redactor takes from them: each password
 * (the project's users' and the instance admin's) under the variable that carries it (else the
 * service's name for it), and each other value that holds a password (a URL) whole under its own
 * variable.
 */
const variablesOf = (
  loaded: Loaded,
  definition: ServiceDefinition,
  {
    address,
    names,
    passwords,
    admin,
  }: {
    address: { host: string; port: number; version: string };
    names: Map<number, string>;
    passwords: ReadonlyMap<string, string>;
    admin: AdminTarget;
  },
): { env: Record<string, string>; redaction: Array<RedactionEntry> } => {
  const { attachment, entries, databases } = loaded;
  const env: Record<string, string> = {};
  const redaction: Array<RedactionEntry> = [];
  const first = [...names.values()][0] ?? '';
  const userOfDatabase = (databaseId: number | null): string =>
    databases.find(({ id }) => id === databaseId)?.dbUser ?? attachment.dbUser;
  const passwordOfUser = (user: string): string => {
    const found = passwords.get(user);
    if (found === undefined) {
      throw missingPassword(definition, `${definition.label} ${attachment.version}`);
    }
    return found;
  };
  const password = passwordOfUser(attachment.dbUser);
  for (const entry of entries) {
    if (!ENV_NAME_PATTERN.test(entry.envName) || isReservedEnvName(entry.envName)) {
      console.error(
        `Service variable ${entry.id} (${entry.envName}) was not given to the launch: reserved name`,
      );
      continue;
    }
    const database = entry.databaseId === null ? first : (names.get(entry.databaseId) ?? first);
    const user = userOfDatabase(entry.databaseId);
    const own = passwordOfUser(user);
    const values = definition.exposedValues(address, { user, password: own, database });
    const value =
      valueOf(values, { user: admin.user, password: admin.password }, entry.carries) ?? '';
    env[entry.envName] = value;
    if (
      entry.carries !== 'password' &&
      entry.carries !== 'adminPassword' &&
      (value.includes(own) || value.includes(admin.password))
    ) {
      redaction.push({ label: entry.envName, value });
    }
  }
  const labelOf = (carries: 'password' | 'adminPassword', fallback: string): string =>
    entries.find((entry) => entry.carries === carries)?.envName ??
    `${definition.label} ${attachment.version} ${fallback}`;
  redaction.push({ label: labelOf('password', 'password'), value: password });
  redaction.push({ label: labelOf('adminPassword', 'admin password'), value: admin.password });
  for (const { user, database } of credentialsOf(loaded)) {
    if (user === attachment.dbUser) continue;
    redaction.push({
      label: `${definition.label} ${attachment.version} password (${database?.name ?? user})`,
      value: passwordOfUser(user),
    });
  }
  return { env, redaction };
};

export interface RuntimeEnvs {
  projectRuntimeEnv: (projectId: number, options: RuntimeEnvOptions) => Promise<RuntimeEnv>;
}

// the 12 hex characters a session copy's name ends in (names.ts sessionTag)
const SESSION_TAG = new RegExp(`^[0-9a-f]{${SESSION_TAG_LENGTH}}$`);

export const createRuntimeEnv = (attachments: Attachments): RuntimeEnvs => {
  const { ctx } = attachments;
  const { instances, registry, withProject } = ctx;
  const loadProject = async (projectId: number): Promise<Array<Loaded>> => loadAll({ projectId });
  const publish = async (rows: ReadonlyArray<Loaded>): Promise<void> => publishViews(ctx, rows);

  // Makes a session-scoped attachment's session databases on its (started) instance.
  // Makes each database's copy for this session, by and for that database's own user.
  const provisionSession = async (
    loaded: Loaded,
    copies: ReadonlyMap<number, string>,
    passwords: ReadonlyMap<string, string>,
  ): Promise<void> => {
    const { attachment } = loaded;
    const definition = registry.get(attachment.service);
    const names = [...copies.values()];
    for (const name of names) {
      if (!definition.namePattern.test(name)) {
        throw new ServicesError(
          `${definition.label} cannot use the session database "${name}"`,
          'invalid',
        );
      }
    }
    const admin = await instances.adminTarget(attachment.instanceId);
    const scrub = scrubberOf(admin, passwords.values());
    try {
      for (const { user, database } of credentialsOf(loaded)) {
        const copy = database === null ? undefined : copies.get(database.id);
        if (copy === undefined) continue;
        const password = passwords.get(user);
        if (password === undefined) {
          throw missingPassword(definition, `${definition.label} ${attachment.version}`);
        }
        await definition.provision(admin, { user, password, databases: [copy] });
      }
    } catch (error) {
      // a password that is missing is the attachment's own failure (attachmentBroken), not the copy's
      if (error instanceof ServicesError) throw error;
      throw new ServicesError(
        `${definition.label} ${attachment.version} would not make this session's copies of its databases: ${plainCause(error)} (${scrub(reasonOf(error))}). The turn did not start; the next one tries again.`,
        'conflict',
        'sessionCopyFailed',
        { detail: scrub(reasonOf(error)) },
      );
    }
  };

  // The tags of the sessions whose copies on this instance stay: the project's sessions that are
  // not retired, and every session holding a lease on it for the project now (one that is running,
  // retired or moved to another project meanwhile).
  const liveTags = async (projectId: number, instanceId: number): Promise<Set<string>> => {
    const leased = holdersFor(instances.leaseHolders(instanceId), projectId).flatMap((who) => {
      const session = sessionOf(who);
      return session === null ? [] : [session];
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
          const listed = await definition.listDatabases(admin);
          const live = await liveTags(projectId, attachment.instanceId);
          // each database's copies, with the user that made them and holds their grants
          for (const { name: base, dbUser } of databases) {
            const dead = [
              ...new Set(
                listed.filter((name) => {
                  const tag = name.slice(base.length + 2);
                  return name.startsWith(`${base}_s`) && SESSION_TAG.test(tag) && !live.has(tag);
                }),
              ),
            ];
            if (dead.length === 0) continue;
            await definition.dropDatabases(admin, {
              user: dbUser,
              databases: dead,
              keep: databases.map(({ name }) => name),
            });
          }
        } catch (error) {
          console.error(
            `Dropping ended sessions' databases on ${definition.label} ${attachment.version} failed: ${reasonOf(error)}`,
          );
        }
      }
    });

  // What a launch leaves behind: each attachment's lastUsedAt, pushed, and the ended sessions'
  // copies dropped (a failure there is logged; the launch goes on). An abort ends the wait for the
  // sweep, which takes the project's lock, and leaves the sweep to run.
  const afterLaunch = async (
    projectId: number,
    rows: ReadonlyArray<Loaded>,
    signal: AbortSignal,
  ): Promise<void> => {
    if (rows.length === 0) return;
    await ServiceAttachment.update(
      { lastUsedAt: new Date() },
      { where: { id: rows.map(({ attachment }) => attachment.id) }, silent: true },
    );
    await publish(await loadProject(projectId));
    if (!rows.some(({ attachment }) => attachment.scope === 'session')) return;
    await untilAborted(
      signal,
      sweepSessionDatabases(projectId).catch((error: unknown) => {
        console.error(`Sweeping project ${projectId}'s ended sessions' databases failed`, error);
      }),
    );
  };

  const projectRuntimeEnv = async (
    projectId: number,
    { consumer, sessionId, signal }: RuntimeEnvOptions,
  ): Promise<RuntimeEnv> => {
    const holder = holderOf(projectId, sessionId === null ? consumer : `session:${sessionId}`);
    const stop = signal ?? new AbortController().signal;
    // the leases are taken, and beaten from here on, under the lock a removal takes too; an abort
    // while the lock is held elsewhere (an edit, a detach, a project's delete, each of which can
    // start an instance under it) ends the wait at once, and the lock's work, when it runs, takes
    // nothing, or gives back what it took
    const taking = withProject(projectId, async () => {
      stop.throwIfAborted();
      const everything = await loadProject(projectId);
      stop.throwIfAborted();
      // a launch with no session has no one to make a session-scoped attachment's copies for: it
      // is left out, with no variable and no lease (docs/services.md), and told to the caller
      const loaded =
        sessionId === null
          ? everything.filter(({ attachment }) => attachment.scope === 'project')
          : everything;
      return {
        rows: loaded,
        skipped: everything
          .filter((row) => !loaded.includes(row))
          .map(({ attachment }) => ({
            id: attachment.id,
            service: attachment.service,
            version: attachment.version,
          })),
        held: instances.holdLeases(
          loaded.map(({ attachment }) => attachment.instanceId),
          holder,
        ),
      };
    });
    const { rows, held, skipped } = await untilAborted(stop, taking).catch((error: unknown) => {
      if (stop.aborted) {
        taking.then(
          ({ held: late }) => late.release(),
          () => undefined,
        );
      }
      throw error;
    });
    try {
      // only the waits are cut short by an abort: a start goes on for any other waiter, and a
      // provisioning left running ends within its admin deadline
      const started = await untilAborted(
        stop,
        Promise.all(
          rows.map(async ({ attachment }) => instances.ensureRunning(attachment.instanceId)),
        ),
      );
      await untilAborted(stop, ensureServed(ctx, rows));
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
        if (instance === undefined) throw new Error(`No instance started for ${attachment.id}`);
        const passwords = await passwordsOf(ctx, loaded);
        const names = databasesFor(loaded, sessionId);
        if (attachment.scope === 'session') {
          await untilAborted(stop, provisionSession(loaded, names, passwords));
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
        // read at this launch from the instance's container, so a wipe's new password is the one
        // given (definition.ts)
        const admin = await instances.adminTarget(attachment.instanceId);
        const resolved = variablesOf(loaded, definition, { address, names, passwords, admin });
        Object.assign(env, resolved.env);
        secretsForRedaction.push(...resolved.redaction);
        notes.set(attachment.id, definition.notes(attachment.version));
      }
      await afterLaunch(projectId, rows, stop);
      stop.throwIfAborted();
      return { env, secretsForRedaction, routes, notes, skipped, release: held.release };
    } catch (error) {
      held.release();
      throw error;
    }
  };

  return { projectRuntimeEnv };
};
