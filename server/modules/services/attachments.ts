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
import { publishHubRowUpdated, publishRowUpdated } from '../library/rowUpdated';
import { updateAttachment } from './attachmentEdit';
import { adoptableOf, leftoverRefusals, planAttach, refuseOnServer } from './attachmentPlan';
import type { Plan } from './attachmentPlan';
import { provisionOnStart, storeFailure } from './attachmentProvision';
import {
  deleteRows,
  fail,
  guarded,
  holderOf,
  loadAll,
  ownAttachment,
  ownProject,
  reasonOf,
  reservedOn,
  scrubberOf,
  throwRefusals,
  WORK_HOLDER,
  writeRows,
} from './attachmentRows';
import type { AttachmentCtx, FieldRefusal, Loaded } from './attachmentRows';
import { refuseLeased } from './attachmentLeases';
import { previewOf, publishViews, variableViews, viewsOf } from './attachmentViews';
import { generatePassword, isOrExtends } from './definition';
import type { AdminTarget } from './definition';
import { namesOf, plainCause, ServicesError } from './errors';
import { createLocks } from './instances';
import type { Instances } from './instances';
import type { Registry } from './registry';
import type { Refusal } from './settings';

/*
 * Service attachments (docs/services.md, "Attachments, databases and credentials"; migration 74;
 * shared/validation/ServiceAttachment.ts for every route and shape). An attachment is a project's
 * use of one service version: the instance it runs on (the project's own for an
 * instance-per-project service, the version's shared one for MySQL), the project's user there
 * (`hub_p<project id>`, names.ts userOf), a generated password sealed as a secret of kind
 * `service`, the databases it names, and the environment variables its sessions get.
 *
 * Attaching: the service must be on and the version allowed; every name is checked
 * (attachmentPlan.ts: the service's pattern, another attachment's database on the same shared
 * server, a database the shared server holds that no attachment owns unless only this project's own
 * user is granted it, a variable a typed secret or another attachment has, a reserved variable);
 * the instance is found or made, leased and started (ensureRunning, whose start hook provisions
 * every attachment already on it), outside the project's lock; then under the project's lock and
 * the instance's the names are checked again, the user and the databases are provisioned, and only
 * then are the rows written, in one transaction that checks the variable names and the settings
 * again (attachmentRows.ts writeRows). All or nothing: a provision that fails drops what it made on
 * the server, rows that fail to write drop the user and databases again, and an instance this
 * attach made is removed with them, so a failed attach leaves nothing behind in the hub or on the
 * service that was not there before it: the project's own data an earlier crash left (an orphan it
 * took back) stays, with the user granted it. A failure's text is scrubbed of the new password and
 * the admin password before it is thrown.
 *
 * The start hook (attachmentProvision.ts) provisions every attachment of the instance being
 * started, on every start, each on its own: one that fails is recorded on its row and the start
 * goes on, so one project's broken attachment never stops a shared server for the others.
 *
 * Detaching is refused while a session of the project holds a lease on the instance (any holder,
 * for a per-project instance). Otherwise a per-project instance is removed whole (its container,
 * its data, its row), since its data was the attachment's; on a shared instance the attachment's
 * databases, their scratch and session copies and its user are dropped, never another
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

// Provisions a planned attach on its (locked, leased, running) instance and writes its rows;
// returns its id.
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
  const admin = await ctx.instances.adminTarget(instanceId);
  const scrub = scrubberOf(admin, password, `${definition.label} ${version} password`);
  await refuseOnServer(definition, admin, instanceId, {
    list: p.databases,
    path: 'databases',
    except: null,
    user: p.user,
  });
  const reserved = await reservedOn(instanceId, null);
  // what the server held before this attempt among the names it attaches: the project's own data a
  // crash left (an orphan refuseOnServer let it take back), which a failed attempt must not drop
  const before = new Set(await definition.listDatabases(admin));
  const found = [...before].filter((name) =>
    p.databases.some((wanted) => isOrExtends(name, wanted)),
  );
  /*
   * A failed attempt's undo. With nothing found, the user and everything it made go. With the
   * project's own data found, only the databases this attempt made go (none that found data extends,
   * whose grant keeps that data reachable), and the user stays with its grants on what was found, so
   * that data is still the project's to take back on its next attach.
   */
  const undo = async (): Promise<void> => {
    const made = p.databases.filter(
      (name) => !before.has(name) && !found.some((data) => isOrExtends(data, name)),
    );
    try {
      if (found.length === 0) {
        await definition.deprovision(admin, { user: p.user, databases: p.databases, reserved });
      } else if (made.length > 0) {
        await definition.dropDatabases(admin, {
          user: p.user,
          databases: made,
          keep: found,
          reserved,
        });
      }
    } catch (error) {
      console.error(
        `Dropping a failed attach's user and databases on ${definition.label} ${version} failed: ${scrub(reasonOf(error))}`,
      );
    }
  };
  try {
    // no attachment owns the user yet: an orphan's old grants are revoked first
    await definition.provision(admin, {
      user: p.user,
      password,
      databases: p.scope === 'project' ? p.databases : [],
      reserved,
      startOver: true,
    });
  } catch (error) {
    await undo();
    throw new ServicesError(
      `${definition.label} ${version} would not make the project's user or databases: ${plainCause(error)}. Nothing was attached.`,
      'conflict',
      'provisionFailed',
      { detail: scrub(reasonOf(error)) },
    );
  }
  try {
    return await writeRows({ ...p, userId, project, instanceId, password }, ctx.registry);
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
    return await oneView(ctx, id);
  } catch (error) {
    lease.release();
    if (first.instanceId === null) await removeUnused(ctx, instance.id);
    throw error;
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
 * The answer to a shared detach whose drop failed, leading with what happened to the data: the
 * attachment's databases the server no longer holds (the drop reached them first), which mark the
 * attachment broken so the project's next launch makes them again, empty, before its agent runs; or
 * that none was lost. When the server cannot be asked, it says some may be gone, and marks it too.
 */
const detachFailed = async (
  ctx: AttachmentCtx,
  {
    attachment,
    databases,
    admin,
  }: { attachment: ServiceAttachment; databases: Array<string>; admin: AdminTarget },
  error: unknown,
): Promise<ServicesError> => {
  const definition = ctx.registry.get(attachment.service);
  const label = `${definition.label} ${attachment.version}`;
  const scrub = scrubberOf(admin, null);
  const onServer = await definition.listDatabases(admin).catch(() => null);
  const gone =
    attachment.scope === 'project' && onServer !== null
      ? databases.filter((name) => !onServer.includes(name))
      : null;
  const cause = `${label} did not finish dropping the attachment's databases and user (${plainCause(error)})`;
  const message =
    gone !== null && gone.length === 0
      ? `Nothing was removed and no database lost its data: ${cause}. The attachment is kept; remove it again to finish.`
      : `${gone === null ? 'Some of its databases may be gone' : `${namesOf(gone.map((name) => `"${name}"`))} lost ${gone.length === 1 ? 'its' : 'their'} data`}: ${cause}. The attachment is kept and marked broken, so the next session start makes its databases again, empty; remove it again to finish.`;
  if (gone === null || gone.length > 0) await storeFailure(ctx, attachment.id, message);
  return new ServicesError(message, 'conflict', 'detachFailed', { detail: scrub(reasonOf(error)) });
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
        try {
          await definition.deprovision(admin, { user: attachment.dbUser, databases, reserved });
        } catch (error) {
          throw await detachFailed(ctx, { attachment, databases, admin }, error);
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
    publishHubRowUpdated({ type: 'rowUpdated', kind: 'serviceInstance', row: instance });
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
    await detachShared(ctx, attachment, databases);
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
    attach: async (userId, projectId, input) => attachWith(ctx, { userId, projectId, input }),
    update: async (userId, id, input) => {
      const dropped = await updateAttachment(ctx, { userId, id, input });
      return { ...(await oneView(ctx, id)), dropped };
    },
    detach: async (userId, id) => {
      const found = await ownAttachment(userId, id);
      return ctx.withProject(found.projectId, async () =>
        detachLocked(ctx, await ownAttachment(userId, id)),
      );
    },
    removeProjectAttachments: async (projectId) => removeProject(ctx, projectId),
    serviceVariables: async (userId, projectId) =>
      variableViews(
        registry,
        await loadAll({ userId, ...(projectId === null ? {} : { projectId }) }),
      ),
    ctx,
  };
};
