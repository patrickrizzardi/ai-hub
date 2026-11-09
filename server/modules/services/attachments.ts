import * as v from 'valibot';
import { sequelize } from '../../database/models';
import type Project from '../../database/models/Project';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceInstance from '../../database/models/ServiceInstance';
import { AttachInputSchema } from '../../../shared/validation/ServiceAttachment';
import type {
  AttachmentEditResult,
  AttachmentView,
  AttachPreview,
  DetachResult,
  ServiceVariableView,
} from '../../../shared/validation/ServiceAttachment';
import { publishRowUpdated } from '../library/rowUpdated';
import { updateAttachment } from './attachmentEdit';
import { adoptableOf, leftoverRefusals, planAttach, refuseOnServer } from './attachmentPlan';
import type { Plan } from './attachmentPlan';
import { provisionOnStart, storeFailure } from './attachmentProvision';
import {
  alsoGoneOf,
  credentialsOf,
  deleteRows,
  fail,
  guarded,
  holderOf,
  loadAll,
  ownAttachment,
  ownProject,
  reasonOf,
  reserveDatabaseIds,
  reservedOn,
  scrubberOf,
  throwRefusals,
  WORK_HOLDER,
  writeRows,
} from './attachmentRows';
import type { AttachmentCtx, FieldRefusal, Loaded, NewDatabase } from './attachmentRows';
import { databaseUserOf } from './names';
import { refuseLeased } from './attachmentLeases';
import { previewOf, publishViews, variableViews, viewsOf } from './attachmentViews';
import { generatePassword } from './definition';
import type { AdminTarget } from './definition';
import { namesOf, plainCause, sentenceOf, ServicesError } from './errors';
import { beginAttempt, beginAttempts } from './madeByAttempt';
import type { Attempt } from './madeByAttempt';
import { ServiceStartError } from './startError';
import { asViewer, publishInstance, publishInstanceLeft } from './instanceAccess';
import { createLocks } from './instances';
import type { Instances } from './instances';
import type { Registry } from './registry';
import type { Refusal } from './settings';

/*
 * Service attachments (docs/services.md, "Attachments, databases and credentials"; migration 76;
 * shared/validation/ServiceAttachment.ts for every route and shape). An attachment is a project's
 * use of one service version: the instance it runs on (the project's own for an
 * instance-per-project service, the version's shared one for MySQL), the databases it names, each
 * with a user and a generated password of its own sealed as a secret of kind `service` (the first
 * database's are the attachment's own, `hub_p<project id>`, names.ts userOf; every other's
 * `hub_p<project id>_d<id>`, databaseUserOf), and the environment variables its sessions get.
 *
 * Attaching: the service must be on and the version allowed; every name is checked
 * (attachmentPlan.ts: the service's pattern, another attachment's database on the same shared
 * server, a database the shared server holds that no attachment owns unless only this project's own
 * user is granted it, a variable a typed secret or another attachment has, a reserved variable);
 * the instance is found or made, leased and started (ensureRunning, whose start hook provisions
 * every attachment already on it), outside the project's lock; then under the project's lock and
 * the instance's the names are checked again, the user and the databases are provisioned, and only
 * then are the rows written, in one transaction that checks the variable names and the settings
 * again (attachmentRows.ts writeRows). All or nothing: the server is read before the provision
 * (madeByAttempt.ts), and a provision or rows that fail take back exactly what this attempt made
 * there (the databases and user it created, the grants it added or revoked), and an instance this
 * attach made is removed with them, so a failed attach leaves nothing behind in the hub or on the
 * service that was not there before it, and drops nothing that was: the project's own data an
 * earlier crash left (an orphan it took back) stays, with the user granted it. A first attach
 * whose instance does not start says whether that instance is kept (ServiceStartError
 * instanceKept). A failure's text is scrubbed of the new password and the admin password before it
 * is thrown.
 *
 * The start hook (attachmentProvision.ts) provisions every attachment of the instance being
 * started, on every start, each on its own: one that fails is recorded on its row and the start
 * goes on, so one project's broken attachment never stops a shared server for the others.
 *
 * Detaching is refused while a session of the project holds a lease on the instance (any holder,
 * for a per-project instance). Otherwise a per-project instance is removed whole (its container,
 * its data, its row), since its data was the attachment's; on a shared instance the attachment's
 * databases, their scratch and session copies and its users are dropped, never another
 * attachment's (`reserved`). Then its rows and its secret go, in one transaction. A project's
 * delete detaches every attachment first and removes every instance of its own nothing attaches,
 * all refused if any is leased.
 *
 * Locks, always in this order: the project's, the instance's, the attachment's (attachmentRows.ts
 * AttachmentCtx). Nothing waits for an instance's start while holding the attachment's.
 * The hub is one process, so the locks are process memory, like the instances' own.
 */

export type { Loaded };

export interface AttachmentsOptions {
  instances: Instances;
  registry: Registry;
}

export interface RuntimeEnvOptions {
  // where the values are used: inside a sandbox (127.0.0.1 and a port per launch) or by a process
  // in the hub (the services host and the published port)
  consumer: 'sandbox' | 'hub';
  // the session the launch belongs to: needed for a session-scoped attachment's databases, and
  // named on the leases (a removal waits for it); null for a terminal or another consumer
  sessionId: string | null;
  // aborts the launch wherever it waits (a turn's Stop): for the project's lock, its instances'
  // start or any provisioning step; the wait ends at once with the signal's reason, the leases are
  // released (or never taken), and a start goes on for any other waiter (an instance nobody leases
  // when it finishes arms its idle timer)
  signal?: AbortSignal;
}

export interface Attachments {
  list: (userId: number, projectId: number) => Promise<Array<AttachmentView>>;
  listAll: (userId: number) => Promise<Array<AttachmentView>>;
  preview: (userId: number, projectId: number, input: unknown) => Promise<AttachPreview>;
  attach: (userId: number, projectId: number, input: unknown) => Promise<AttachmentView>;
  update: (userId: number, id: number, input: unknown) => Promise<AttachmentEditResult>;
  detach: (userId: number, id: number) => Promise<DetachResult>;
  // every attachment of the project detached, refused (with nothing dropped) while any is leased
  removeProjectAttachments: (projectId: number) => Promise<void>;
  serviceVariables: (
    userId: number,
    projectId: number | null,
  ) => Promise<Array<ServiceVariableView>>;
  // what runtimeEnv.ts works with
  ctx: AttachmentCtx;
}

export { holderOf, reservedOn } from './attachmentRows';

const oneView = async (ctx: AttachmentCtx, id: number): Promise<AttachmentView> => {
  const rows = await loadAll({ id });
  const [view] = await viewsOf(ctx, rows);
  if (view === undefined) throw new ServicesError('No such service attachment', 'notFound');
  await publishViews(ctx, rows);
  return view;
};

/*
 * Removes an instance nothing attaches (one a failed attach made), under the instance's lock, so an
 * attach of another project to the same new shared instance either has its rows written first (and
 * the count keeps the instance) or waits; one that has not reached the lock yet holds a lease, which
 * makes the removal refuse. A failure is logged, never thrown over the attach's own error.
 */
const removeUnused = async (ctx: AttachmentCtx, instanceId: number): Promise<void> =>
  ctx
    .withInstance(instanceId, async () => {
      if ((await ServiceAttachment.count({ where: { instanceId } })) > 0) return;
      await ctx.instances.remove(instanceId, async () => Promise.resolve());
    })
    .catch((error: unknown) => {
      console.error(
        `Removing service instance ${instanceId} after a failed attach failed: ${reasonOf(error)}`,
      );
    });

/*
 * Provisions a planned attach on its (locked, leased, running) instance and writes its rows;
 * returns its id. Every database gets its own user and password, the first the attachment's own
 * (`hub_p<project>`), each other `hub_p<project>_d<id>` on an id reserved now, so the server is
 * provisioned before the rows that name the users exist; a service with no databases gets the
 * attachment's user alone.
 */
const provisionAndWrite = async (
  ctx: AttachmentCtx,
  {
    userId,
    project,
    p,
    instanceId,
  }: { userId: number; project: Project; p: Plan; instanceId: number },
): Promise<number> => {
  const { definition, version } = p;
  await ctx.instances.ensureRunning(instanceId);
  const password = generatePassword();
  const ids = await reserveDatabaseIds(p.databases.length);
  const databases: Array<NewDatabase> = p.databases.map((name, index) => {
    const id = ids[index];
    if (id === undefined) throw new Error('A reserved database id is missing');
    return index === 0
      ? { id, name, user: p.user, password }
      : { id, name, user: databaseUserOf(project.id, id), password: generatePassword() };
  });
  const users =
    databases.length === 0
      ? [{ user: p.user, password, names: [] as Array<string> }]
      : databases.map(({ user, password: own, name }) => ({ user, password: own, names: [name] }));
  const admin = await ctx.instances.adminTarget(instanceId);
  const scrub = scrubberOf(
    admin,
    users.map(({ password: own }) => own),
    `${definition.label} ${version} password`,
  );
  await refuseOnServer(definition, admin, instanceId, {
    list: p.databases,
    path: 'databases',
    except: null,
    user: p.user,
    viewer: userId,
  });
  const reserved = await reservedOn(instanceId, null);
  const failed = (error: unknown): ServicesError =>
    new ServicesError(
      `${definition.label} ${version} would not make the project's users or databases: ${plainCause(error)}. Nothing was attached.`,
      'conflict',
      'provisionFailed',
      { detail: scrub(reasonOf(error)) },
    );
  /*
   * The server read before anything is made, once per user (madeByAttempt.ts), so a failed attempt
   * takes back what it made and nothing else: never the project's own data an earlier crash left
   * (an orphan refuseOnServer let it take back, or a per-project instance's databases under other
   * names), nor the user that orphan belongs to, nor its grants, which the MySQL provision revokes
   * only once the new ones are in place and the undo gives back.
   */
  const attempt = await beginAttempts(
    definition,
    admin,
    users.map(({ user, names }) => ({
      user,
      databases: p.scope === 'project' ? names : [],
      dropsUser: true,
    })),
  ).catch((error: unknown) => {
    throw failed(error);
  });
  const undo = async (): Promise<void> => {
    await attempt.undo().catch((error: unknown) => {
      console.error(
        `Taking back a failed attach's users and databases on ${definition.label} ${version} failed: ${scrub(reasonOf(error))}`,
      );
    });
  };
  try {
    // no attachment owns these users yet: an orphan's other grants are revoked once these are made
    for (const { user, password: own, names } of users) {
      await definition.provision(admin, {
        user,
        password: own,
        databases: p.scope === 'project' ? names : [],
        reserved,
        startOver: true,
      });
    }
  } catch (error) {
    await undo();
    throw failed(error);
  }
  try {
    return await writeRows(
      { ...p, userId, project, instanceId, password, databases },
      ctx.registry,
    );
  } catch (error) {
    await undo();
    throw error;
  }
};

/*
 * An attach. The plan's refusals are thrown first; then the instance is found or made, leased (so
 * its idle timer cannot stop it under the work) and started, outside the project's lock, since a
 * start can pull an image for minutes and the project's launches queue behind that lock. Then,
 * under the project's lock and the instance's, the plan is made again (another attach or a detach
 * may have finished meanwhile) and the attach provisioned and written. On a failure the lease ends
 * and an instance nothing attaches is removed (removeUnused).
 */
const attachWith = async (
  ctx: AttachmentCtx,
  { userId, projectId, input }: { userId: number; projectId: number; input: unknown },
): Promise<AttachmentView> => {
  const body = v.parse(AttachInputSchema, input);
  const project = await ownProject(userId, projectId);
  const first = await planAttach(ctx.registry, project, body);
  if (first.whole !== null) throw fail(first.whole);
  throwRefusals(first.refusals);
  const instance = await ctx.instances.findOrCreate({
    service: first.definition.name,
    version: first.version,
    projectId: first.definition.isolation === 'shared-instance' ? null : projectId,
  });
  const lease = ctx.instances.holdLeases([instance.id], holderOf(projectId, WORK_HOLDER));
  try {
    await ctx.instances.ensureRunning(instance.id);
    const id = await ctx.withProject(projectId, async () => {
      const p = await planAttach(ctx.registry, await ownProject(userId, projectId), body);
      if (p.whole !== null) throw fail(p.whole);
      throwRefusals(p.refusals);
      return ctx.withInstance(instance.id, async () =>
        provisionAndWrite(ctx, { userId, project, p, instanceId: instance.id }),
      );
    });
    lease.release();
    const view = await oneView(ctx, id);
    // the instance reaches this account's other clients too, now that it sees it
    publishInstance(view.instance);
    return view;
  } catch (error) {
    lease.release();
    if (first.instanceId === null) await removeUnused(ctx, instance.id);
    if (!(error instanceof ServiceStartError)) throw error;
    // whether the failed instance is still there to look at, or went with this attach
    const kept = (await ServiceInstance.count({ where: { id: instance.id } })) > 0;
    throw new ServiceStartError(
      `${sentenceOf(error.message)} Nothing was attached.`,
      error.logLines,
      kept,
      instance.id,
    );
  }
};

const previewWith = async (
  ctx: AttachmentCtx,
  { userId, projectId, input }: { userId: number; projectId: number; input: unknown },
): Promise<AttachPreview> => {
  const body = v.parse(AttachInputSchema, input);
  const project = await ownProject(userId, projectId);
  const p = await planAttach(ctx.registry, project, body);
  // a running shared server is asked what it already holds; a stopped one is not started for a
  // preview, and the attach asks it then (the preview says it skipped the check)
  let leftoverCheck: 'done' | 'skipped' = 'done';
  if (p.instanceId !== null && p.definition.isolation === 'shared-instance') {
    const instance = await ctx.instances.find(p.instanceId);
    leftoverCheck = 'skipped';
    if (instance.state === 'running') {
      try {
        const admin = await ctx.instances.adminTarget(p.instanceId);
        const onServer = await p.definition.listDatabases(admin);
        const owned = await reservedOn(p.instanceId, null);
        const adoptable = await adoptableOf(p.definition, admin, {
          user: p.user,
          names: p.databases,
          onServer,
          owned,
        });
        p.refusals.push(
          ...leftoverRefusals(
            p.definition,
            { names: p.databases, path: 'databases' },
            { onServer, owned, adoptable },
          ),
        );
        leftoverCheck = 'done';
      } catch (error) {
        console.warn(
          `A preview could not list the ${p.definition.label} databases: ${reasonOf(error)}`,
        );
      }
    }
  }
  const refusalAt = (path: string): Refusal | null =>
    p.refusals.find((found: FieldRefusal) => found.path === path)?.refusal ?? null;
  const at = { version: p.version, user: p.user, scope: p.scope };
  return {
    service: p.definition.name,
    label: p.definition.label,
    version: p.version,
    isolation: p.definition.isolation,
    scope: p.scope,
    user: p.user,
    sharedWith: p.sharedWith,
    refusal: p.whole,
    databases: p.databases.map((name, index) => ({
      name,
      refusal: refusalAt(`databases.${index}`),
    })),
    env: p.env.map(({ carries, envName }) => ({
      carries,
      envName,
      preview: previewOf(p.definition, at, carries, p.databases[0] ?? null),
      refusal: refusalAt(`env.${carries}`),
    })),
    notes: p.definition.notes(p.version),
    leftoverCheck,
  };
};

/*
 * The answer to a shared detach whose drop failed, leading with what happened to the data, read off
 * the server against what it held before the drop (madeByAttempt.ts): the attachment's databases it
 * no longer holds, which mark the attachment broken so the project's next launch makes them again,
 * empty, before its agent runs, and any scratch database or session copy the drop took, which are
 * not made again (a session's copies come back empty at its next start); or that none was lost.
 * When the server cannot be asked, it says some may be gone, and marks it too.
 */
const detachFailed = async (
  ctx: AttachmentCtx,
  {
    attachment,
    databases,
    admin,
    attempt,
  }: {
    attachment: ServiceAttachment;
    databases: Array<string>;
    admin: AdminTarget;
    attempt: Attempt | null;
  },
  error: unknown,
): Promise<ServicesError> => {
  const definition = ctx.registry.get(attachment.service);
  const label = `${definition.label} ${attachment.version}`;
  const scrub = scrubberOf(admin, []);
  // no record: the server could not be read before the drop, so nothing was dropped
  const gone = attempt === null ? [] : ((await attempt.compare().catch(() => null))?.gone ?? null);
  const own = attachment.scope === 'project' ? databases : [];
  const lost = gone?.filter((name) => own.includes(name)) ?? null;
  const others = gone?.filter((name) => !own.includes(name)) ?? [];
  const cause = `${label} did not finish dropping the attachment's databases and user (${plainCause(error)})`;
  const quoted = (names: ReadonlyArray<string>): string =>
    namesOf(names.map((name) => `"${name}"`));
  const also = alsoGoneOf(attachment.scope, others);
  if (lost !== null && lost.length === 0) {
    const message =
      others.length === 0
        ? `Nothing was removed and no database lost its data: ${cause}. The attachment is kept; remove it again to finish.`
        : `${quoted(others)} lost ${others.length === 1 ? 'its' : 'their'} data: ${cause}. The attachment is kept with its databases; remove it again to finish.${also}`;
    return new ServicesError(message, 'conflict', 'detachFailed', {
      detail: scrub(reasonOf(error)),
    });
  }
  const what =
    lost === null
      ? 'Some of its databases may be gone'
      : `${quoted(lost)} lost ${lost.length === 1 ? 'its' : 'their'} data`;
  await storeFailure(ctx, attachment.id, {
    kind: 'provision',
    cause:
      lost === null
        ? `removing the attachment stopped partway (${plainCause(error)}), and some of its databases may be gone.`
        : `removing the attachment stopped partway (${plainCause(error)}), and ${quoted(lost)} ${lost.length === 1 ? 'is' : 'are'} gone.`,
  });
  return new ServicesError(
    `${what}: ${cause}. The attachment is kept and marked broken, so the next session start makes its databases again, empty; remove it again to finish.${also}`,
    'conflict',
    'detachFailed',
    { detail: scrub(reasonOf(error)) },
  );
};

/*
 * Drops an attachment from a shared instance (its user, its databases and their copies), then its
 * rows, holding a lease on the instance (so the idle timer cannot stop it under the statements) and
 * then the instance's lock and the attachment's: a start hook that loaded the attachment before
 * this waits, and finds no row once it holds the lock (attachmentProvision.ts). The instance is
 * started first if it is not running; one broken attachment of another project does not stop that.
 */
const detachShared = async (
  ctx: AttachmentCtx,
  attachment: ServiceAttachment,
  databases: Array<string>,
  users: Array<string>,
): Promise<void> => {
  const definition = ctx.registry.get(attachment.service);
  const lease = ctx.instances.holdLeases(
    [attachment.instanceId],
    holderOf(attachment.projectId, WORK_HOLDER),
  );
  try {
    await ctx.instances.ensureRunning(attachment.instanceId);
    await ctx.withInstance(attachment.instanceId, async () =>
      ctx.withAttachment(attachment.id, async () => {
        const admin = await ctx.instances.adminTarget(attachment.instanceId);
        const reserved = await reservedOn(attachment.instanceId, attachment.id);
        const { deprovision } = definition;
        if (deprovision === undefined) {
          throw new Error(`${definition.label} is a shared service with no deprovision`);
        }
        // read first, so a drop that fails partway can say what it took
        let attempt: Attempt | null = null;
        try {
          attempt = await beginAttempt(definition, admin, {
            user: attachment.dbUser,
            databases: [],
            dropsUser: false,
          });
          await deprovision(admin, { users, databases, reserved });
        } catch (error) {
          throw await detachFailed(ctx, { attachment, databases, admin, attempt }, error);
        }
        await guarded(async () =>
          sequelize.transaction(async (transaction) => deleteRows(transaction, attachment)),
        );
      }),
    );
  } finally {
    lease.release();
  }
  const instance = await ctx.instances.find(attachment.instanceId).catch(() => null);
  if (instance !== null) {
    publishInstanceLeft(instance, attachment.userId);
  }
};

// Detaches under the project's lock (the caller holds it).
const detachLocked = async (
  ctx: AttachmentCtx,
  attachment: ServiceAttachment,
): Promise<DetachResult> => {
  await refuseLeased(ctx, [attachment]);
  const [loaded] = await loadAll({ id: attachment.id });
  const databases = loaded?.databases.map(({ name }) => name) ?? [];
  const perProject = ctx.registry.get(attachment.service).isolation === 'instance-per-project';
  if (perProject) {
    // the instance and its data were this attachment's alone: removed whole, which needs no
    // running server and refuses while anything leases it
    // (not under the attachment's lock: remove waits for the instance's own lock, which a start
    // holds while its hook waits for the attachment's; remove runs after that start instead)
    await ctx.withInstance(attachment.instanceId, async () =>
      ctx.instances.remove(attachment.instanceId, async (transaction) =>
        deleteRows(transaction, attachment),
      ),
    );
  } else {
    await detachShared(
      ctx,
      attachment,
      databases,
      loaded === undefined ? [attachment.dbUser] : credentialsOf(loaded).map(({ user }) => user),
    );
  }
  publishRowUpdated(attachment.userId, {
    type: 'rowUpdated',
    kind: 'serviceAttachmentRemoved',
    row: { id: attachment.id, projectId: attachment.projectId },
  });
  return {
    id: attachment.id,
    projectId: attachment.projectId,
    databases,
    user: attachment.dbUser,
    variables: loaded?.entries.map(({ envName }) => envName) ?? [],
    instanceRemoved: perProject,
  };
};

/*
 * Every attachment of the project detached, and every instance of its own that nothing attaches
 * (one a crash or a failed removal left) removed with its container and data, so none leaks when
 * the project's row goes and its port is not handed out again. All refused, with nothing dropped,
 * while any is leased.
 */
const removeProject = async (ctx: AttachmentCtx, projectId: number): Promise<void> =>
  ctx.withProject(projectId, async () => {
    const rows = await ServiceAttachment.findAll({
      where: { projectId },
      order: [['id', 'ASC']],
    });
    const own = await ServiceInstance.findAll({ where: { projectId }, order: [['id', 'ASC']] });
    await refuseLeased(ctx, [
      ...rows,
      ...own.map(({ id, service }) => ({ instanceId: id, projectId, service })),
    ]);
    for (const attachment of rows) await detachLocked(ctx, attachment);
    for (const { id } of own) {
      await ctx.withInstance(id, async () => {
        // an attachment's own instance went with its detach above
        if ((await ServiceInstance.count({ where: { id } })) === 0) return;
        if ((await ServiceAttachment.count({ where: { instanceId: id } })) > 0) return;
        await ctx.instances.remove(id, async () => Promise.resolve());
      });
    }
  });

export const createAttachments = ({ instances, registry }: AttachmentsOptions): Attachments => {
  const withLock = createLocks<string>();
  const ctx: AttachmentCtx = {
    instances,
    registry,
    withProject: async (projectId, work) => withLock(`project:${projectId}`, work),
    withInstance: async (instanceId, work) => withLock(`instance:${instanceId}`, work),
    withAttachment: async (attachmentId, work) => withLock(`attachment:${attachmentId}`, work),
  };
  instances.onStarted(async (started) => provisionOnStart(ctx, started));
  return {
    list: async (userId, projectId) => {
      await ownProject(userId, projectId);
      return viewsOf(ctx, await loadAll({ projectId, userId }));
    },
    listAll: async (userId) => viewsOf(ctx, await loadAll({ userId })),
    preview: async (userId, projectId, input) => previewWith(ctx, { userId, projectId, input }),
    // a failed start's text reaches the caller scrubbed of other accounts' names (asViewer)
    attach: async (userId, projectId, input) =>
      asViewer(userId, async () => attachWith(ctx, { userId, projectId, input })),
    update: async (userId, id, input) =>
      asViewer(userId, async () => {
        const dropped = await updateAttachment(ctx, { userId, id, input });
        return { ...(await oneView(ctx, id)), dropped };
      }),
    detach: async (userId, id) =>
      asViewer(userId, async () => {
        const found = await ownAttachment(userId, id);
        return ctx.withProject(found.projectId, async () =>
          detachLocked(ctx, await ownAttachment(userId, id)),
        );
      }),
    removeProjectAttachments: async (projectId) => removeProject(ctx, projectId),
    serviceVariables: async (userId, projectId) =>
      variableViews(
        registry,
        await loadAll({ userId, ...(projectId === null ? {} : { projectId }) }),
      ),
    ctx,
  };
};
