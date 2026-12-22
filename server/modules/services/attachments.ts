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
import { planAttach } from './attachmentPlan';
import type { Plan } from './attachmentPlan';
import { provisionOnStart, provisionRows, storeFailure } from './attachmentProvision';
import {
  deleteRows,
  fail,
  holderOf,
  loadAll,
  ownAttachment,
  ownProject,
  reasonOf,
  requireRunning,
  reserveDatabaseIds,
  scrubberOf,
  throwRefusals,
  WORK_HOLDER,
  withProjectRunning,
  writeRows,
} from './attachmentRows';
import type { AttachmentCtx, FieldRefusal, Loaded, NewDatabase } from './attachmentRows';
import { databaseUserOf } from './names';
import { refuseLeased } from './attachmentLeases';
import { previewOf, publishViews, variableViews, viewsOf } from './attachmentViews';
import { generatePassword } from './definition';
import { plainCause, sentenceOf, ServicesError } from './errors';
import { beginAttempts } from './madeByAttempt';
import { ServiceStartError } from './startError';
import { publishInstance } from './instanceAccess';
import { createLocks } from './instances';
import type { Instances } from './instances';
import type { Registry } from './registry';
import type { Refusal } from './settings';

/*
 * Service attachments (docs/services.md, "Attachments, databases and credentials"; migration 76;
 * shared/validation/ServiceAttachment.ts for every route and shape). An attachment is a project's
 * use of one service version: the instance it runs on (the project's own, one per project, service
 * and version, so an instance holds one attachment), the databases it names, each with a user and
 * a generated password of its own sealed as a secret of kind `service` (the first database's are
 * the attachment's own, `hub_p<project id>`, names.ts userOf; every other's
 * `hub_p<project id>_d<id>`, databaseUserOf), and the environment variables its sessions get,
 * the instance's admin among them (runtimeEnv.ts).
 *
 * Attaching: the service must be on and the version allowed; every name is checked
 * (attachmentPlan.ts: the service's pattern, names of one list that overlap, a variable a typed
 * secret or another attachment has, a reserved variable); the instance is found or made, leased
 * and started (ensureRunning), outside the project's lock; then under the project's lock and the
 * instance's the names are checked again, the user and the databases are provisioned, and only
 * then are the rows written, in one transaction that checks the variable names and the settings
 * again (attachmentRows.ts writeRows). All or nothing: the server is read before the provision
 * (madeByAttempt.ts), and a provision or rows that fail take back exactly what this attempt made
 * there (the databases and user it created, the grants it added or revoked), and an instance this
 * attach made is removed with them, so a failed attach leaves nothing behind in the hub or on the
 * service that was not there before it, and drops nothing that was: the project's own data an
 * earlier crash left on its instance stays. A first attach whose instance does not start says
 * whether that instance is kept (ServiceStartError instanceKept). A failure's text is scrubbed of
 * the new password and the admin password before it is thrown.
 *
 * The start hook (attachmentProvision.ts) provisions the attachment of the instance being started,
 * on every start: one that fails is recorded on its row and the start goes on, so its removal
 * (which needs no running server) still works.
 *
 * Detaching is refused while anything holds a lease on the instance. Otherwise the instance is
 * removed whole (its container, its data, its row), since its data was the attachment's, and its
 * rows and its secrets go in the same transaction as the instance's row. A project's delete
 * detaches every attachment first and removes every instance of its own nothing attaches, all
 * refused if any is leased.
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

export { holderOf } from './attachmentRows';

const oneView = async (ctx: AttachmentCtx, id: number): Promise<AttachmentView> => {
  const rows = await loadAll({ id });
  const [view] = await viewsOf(ctx, rows);
  if (view === undefined) throw new ServicesError('No such service attachment', 'notFound');
  await publishViews(ctx, rows);
  return view;
};

/*
 * Removes an instance nothing attaches (one a failed attach made), under the instance's lock, so
 * another attach of the same project and version either has its rows written first (and the count
 * keeps the instance) or waits; one that has not reached the lock yet holds a lease, which makes the
 * removal refuse. A failure is logged, never thrown over the attach's own error.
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
 * Writes a planned attach's rows, then makes their users on its (locked, leased, running) instance;
 * returns its id. Every database gets its own user and password, the first the attachment's own
 * (`hub_p<project>`), each other `hub_p<project>_d<id>` on an id reserved now; a service with no
 * databases gets the attachment's user alone. The rows come first, written unprovisioned, so a
 * crash between the two leaves rows the next launch provisions, never a user no row names. A
 * failure takes the server back as it was read before (madeByAttempt.ts), then deletes the rows;
 * when the server cannot be taken back, the rows stay, marked failed, so the users have a record.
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
  await requireRunning(ctx, instanceId);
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
  const failed = (error: unknown): ServicesError =>
    new ServicesError(
      `${definition.label} ${version} would not make the project's users or databases: ${plainCause(error)}. Nothing was attached.`,
      'conflict',
      'provisionFailed',
      { detail: scrub(reasonOf(error)) },
    );
  /*
   * The server read before anything is made, once per user (madeByAttempt.ts), so a failed attempt
   * takes back what it made and nothing else: never the project's own data an earlier crash left on
   * its instance (databases under other names, or the ones it names, which the provision takes
   * over), nor the grants a provision revokes, which the undo gives back.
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
  const attachmentId = await writeRows(
    { ...p, userId, project, instanceId, password, databases },
    ctx.registry,
  );
  try {
    await provisionRows(ctx, attachmentId, admin);
    return attachmentId;
  } catch (error) {
    const takenBack = await attempt.undo().then(
      () => true,
      (undoError: unknown) => {
        console.error(
          `Taking back a failed attach's users and databases on ${definition.label} ${version} failed: ${scrub(reasonOf(undoError))}`,
        );
        return false;
      },
    );
    if (takenBack) {
      await ctx
        .withAttachment(attachmentId, async () =>
          sequelize.transaction(async (transaction) => {
            const row = await ServiceAttachment.findByPk(attachmentId, { transaction });
            if (row !== null) await deleteRows(transaction, row);
          }),
        )
        .catch((deleteError: unknown) => {
          console.error(
            `Deleting the rows of a failed attach (attachment ${attachmentId}) failed: ${scrub(reasonOf(deleteError))}`,
          );
        });
      throw failed(error);
    }
    await storeFailure(ctx, attachmentId, {
      kind: 'provision',
      cause: `${plainCause(error)}, and the users it made could not be taken back.`,
    });
    throw new ServicesError(
      `${definition.label} ${version} would not make the project's users or databases: ${plainCause(error)}, and what it made could not be taken back, so the attachment was kept, marked broken: the next session start tries again. Remove it to delete it.`,
      'conflict',
      'provisionFailed',
      { detail: scrub(reasonOf(error)) },
    );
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
  const { instance, lease } = await ctx.instances.findOrCreateLeased(
    {
      service: first.definition.name,
      version: first.version,
      projectId,
    },
    holderOf(projectId, WORK_HOLDER),
  );
  try {
    const id = await withProjectRunning(
      ctx,
      { projectId, instanceId: instance.id, startFirst: true },
      async () => {
        const p = await planAttach(ctx.registry, await ownProject(userId, projectId), body);
        if (p.whole !== null) throw fail(p.whole);
        throwRefusals(p.refusals);
        return ctx.withInstance(instance.id, async () =>
          provisionAndWrite(ctx, { userId, project, p, instanceId: instance.id }),
        );
      },
    );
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
    throw error.withMessage((message) => `${sentenceOf(message)} Nothing was attached.`, kept);
  }
};

const previewWith = async (
  ctx: AttachmentCtx,
  { userId, projectId, input }: { userId: number; projectId: number; input: unknown },
): Promise<AttachPreview> => {
  const body = v.parse(AttachInputSchema, input);
  const project = await ownProject(userId, projectId);
  const p = await planAttach(ctx.registry, project, body);
  const refusalAt = (path: string): Refusal | null =>
    p.refusals.find((found: FieldRefusal) => found.path === path)?.refusal ?? null;
  const at = { version: p.version, user: p.user, scope: p.scope };
  return {
    service: p.definition.name,
    label: p.definition.label,
    version: p.version,
    scope: p.scope,
    user: p.user,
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
  };
};

// Detaches under the project's lock (the caller holds it).
const detachLocked = async (
  ctx: AttachmentCtx,
  attachment: ServiceAttachment,
): Promise<DetachResult> => {
  await refuseLeased(ctx, [attachment]);
  const [loaded] = await loadAll({ id: attachment.id });
  const databases = loaded?.databases.map(({ name }) => name) ?? [];
  // the instance and its data were this attachment's alone: removed whole, which needs no running
  // server and refuses while anything leases it (not under the attachment's lock: remove waits for
  // the instance's own lock, which a start holds while its hook waits for the attachment's; remove
  // runs after that start instead)
  await ctx.withInstance(attachment.instanceId, async () =>
    ctx.instances.remove(attachment.instanceId, async (transaction) =>
      deleteRows(transaction, attachment),
    ),
  );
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
    await refuseLeased(ctx, [...rows, ...own.map(({ id }) => ({ instanceId: id }))]);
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
