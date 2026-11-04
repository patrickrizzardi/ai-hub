import * as v from 'valibot';
import { sequelize } from '../../database/models';
import type Project from '../../database/models/Project';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import Session from '../../database/models/Session';
import { AttachInputSchema } from '../../../shared/validation/ServiceAttachment';
import type {
  AttachmentView,
  AttachPreview,
  DetachResult,
  ServiceVariableView,
} from '../../../shared/validation/ServiceAttachment';
import { publishHubRowUpdated, publishRowUpdated } from '../library/rowUpdated';
import { createRedactor } from '../secrets/redact';
import { updateAttachment } from './attachmentEdit';
import { leftoverRefusals, planAttach, refuseOnServer } from './attachmentPlan';
import type { Plan } from './attachmentPlan';
import {
  deleteRows,
  fail,
  guarded,
  holdersFor,
  loadAll,
  namesOf,
  ownAttachment,
  ownProject,
  passwordEntries,
  passwordsOf,
  reasonOf,
  reservedOn,
  SESSION_HOLDER,
  throwRefusals,
  writeRows,
} from './attachmentRows';
import type { AttachmentCtx, FieldRefusal, Loaded } from './attachmentRows';
import { previewOf, publishViews, UUID, variableViews, viewsOf } from './attachmentViews';
import { generatePassword } from './definition';
import { ServicesError } from './errors';
import { createLocks } from './instances';
import type { Instances, StartedInstance } from './instances';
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
 * Attaching, under the project's lock and then the instance's (the same two, in that order,
 * everywhere here): the service must be on and the version allowed; every name is checked
 * (attachmentPlan.ts: the service's pattern, another attachment's database on the same shared
 * server, a database the shared server holds that no attachment owns, a variable a typed secret or
 * another attachment has, a reserved variable); the instance is found or made and started
 * (ensureRunning, whose start hook below provisions every attachment already on it); the user and
 * the databases are provisioned; and only then are the rows written, in one transaction that
 * checks the variable names and the settings again (attachmentRows.ts writeRows). All or nothing: a
 * provision that fails drops what it made on the server, rows that fail to write drop the user and
 * databases again, and an instance this attach made is removed with them, so a failed attach
 * leaves nothing behind in the hub or on the service. A failure's text is scrubbed of the new
 * password and the admin password before it is thrown.
 *
 * The start hook (onStarted) provisions every attachment of the instance being started, on every
 * start: a wiped volume comes back with the users and empty databases, and Dragonfly, which keeps
 * its users in memory, gets them back after any restart. It hands every password it will use to
 * the start's redactor before its first statement. Two runs at once are safe: each definition's
 * provision creates with IF NOT EXISTS or takes the duplicate-object race as done.
 *
 * Detaching is refused while a session of the project holds a lease on the instance (any holder,
 * for a per-project instance). Otherwise a per-project instance is removed whole (its container,
 * its data, its row), since its data was the attachment's; on a shared instance the attachment's
 * databases, their scratch and session copies and its user are dropped, never another
 * attachment's (`reserved`). Then its rows and its secret go, in one transaction. A project's
 * delete detaches every attachment first, all refused if any is leased.
 *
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
}

export interface Attachments {
  list: (userId: number, projectId: number) => Promise<Array<AttachmentView>>;
  listAll: (userId: number) => Promise<Array<AttachmentView>>;
  preview: (userId: number, projectId: number, input: unknown) => Promise<AttachPreview>;
  attach: (userId: number, projectId: number, input: unknown) => Promise<AttachmentView>;
  update: (userId: number, id: number, input: unknown) => Promise<AttachmentView>;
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

// Removes an instance nothing attaches (one a failed attach made), logging what fails.
const removeUnused = async (ctx: AttachmentCtx, instanceId: number): Promise<void> => {
  if ((await ServiceAttachment.count({ where: { instanceId } })) > 0) return;
  await ctx.instances
    .remove(instanceId, async () => Promise.resolve())
    .catch((error: unknown) => {
      console.error(`Removing service instance ${instanceId} after a failed attach failed`, error);
    });
};

// Provisions a planned attach on its (locked) instance and writes its rows; returns its id.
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
  const scrub = createRedactor([
    { label: 'admin password', value: admin.password },
    { label: `${definition.label} ${version} password`, value: password },
  ]).text;
  await refuseOnServer(definition, admin, instanceId, {
    list: p.databases,
    path: 'databases',
    except: null,
  });
  const reserved = await reservedOn(instanceId, null);
  const undo = async (): Promise<void> => {
    await definition
      .deprovision(admin, { user: p.user, databases: p.databases, reserved })
      .catch((error: unknown) => {
        console.error(
          `Dropping a failed attach's user and databases on ${definition.label} ${version} failed: ${scrub(reasonOf(error))}`,
        );
      });
  };
  try {
    await definition.provision(admin, {
      user: p.user,
      password,
      databases: p.scope === 'project' ? p.databases : [],
      reserved,
    });
  } catch (error) {
    await undo();
    throw new ServicesError(
      `${definition.label} refused the project's user or databases, so nothing was attached: ${scrub(reasonOf(error))}`,
      'conflict',
      'provisionFailed',
    );
  }
  try {
    return await writeRows({ ...p, userId, project, instanceId, password }, ctx.registry);
  } catch (error) {
    await undo();
    throw error;
  }
};

const attachWith = async (
  ctx: AttachmentCtx,
  { userId, projectId, input }: { userId: number; projectId: number; input: unknown },
): Promise<AttachmentView> => {
  const body = v.parse(AttachInputSchema, input);
  const project = await ownProject(userId, projectId);
  const id = await ctx.withProject(projectId, async () => {
    const p = await planAttach(ctx.registry, project, body);
    if (p.whole !== null) throw fail(p.whole);
    throwRefusals(p.refusals);
    const instance = await ctx.instances.findOrCreate({
      service: p.definition.name,
      version: p.version,
      projectId: p.definition.isolation === 'shared-instance' ? null : projectId,
    });
    try {
      return await ctx.withInstance(instance.id, async () =>
        provisionAndWrite(ctx, { userId, project, p, instanceId: instance.id }),
      );
    } catch (error) {
      if (p.instanceId === null) await removeUnused(ctx, instance.id);
      throw error;
    }
  });
  return oneView(ctx, id);
};

const previewWith = async (
  ctx: AttachmentCtx,
  { userId, projectId, input }: { userId: number; projectId: number; input: unknown },
): Promise<AttachPreview> => {
  const body = v.parse(AttachInputSchema, input);
  const project = await ownProject(userId, projectId);
  const p = await planAttach(ctx.registry, project, body);
  // a running shared server is asked what it already holds; a stopped one is not started for a
  // preview, and the attach asks it then
  if (p.instanceId !== null && p.definition.isolation === 'shared-instance') {
    const instance = await ctx.instances.find(p.instanceId);
    if (instance.state === 'running') {
      try {
        const admin = await ctx.instances.adminTarget(p.instanceId);
        const onServer = await p.definition.listDatabases(admin);
        p.refusals.push(
          ...leftoverRefusals(
            p.definition,
            { names: p.databases, path: 'databases' },
            { onServer, owned: await reservedOn(p.instanceId, null) },
          ),
        );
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
  };
};

// Refused while a session (or, for a per-project instance, anything) holds an instance of these.
const refuseLeased = async (
  ctx: AttachmentCtx,
  rows: ReadonlyArray<ServiceAttachment>,
): Promise<void> => {
  const holders = [
    ...new Set(
      rows.flatMap((attachment) =>
        holdersFor(
          ctx.instances.leaseHolders(attachment.instanceId),
          ctx.registry.get(attachment.service).isolation === 'shared-instance'
            ? attachment.projectId
            : null,
        ),
      ),
    ),
  ];
  if (holders.length === 0) return;
  const ids = holders.flatMap((who) => {
    const match = SESSION_HOLDER.exec(who);
    return match === null || !UUID.test(match[1] ?? '') ? [] : [match[1] ?? ''];
  });
  const sessions =
    ids.length === 0
      ? []
      : await Session.findAll({ where: { id: ids }, attributes: ['id', 'title'] });
  const names = holders.map((who) => {
    const match = SESSION_HOLDER.exec(who);
    if (match === null) return 'a terminal';
    return sessions.find(({ id }) => id === match[1])?.title ?? 'an untitled session';
  });
  throw new ServicesError(
    `${holders.length} ${holders.length === 1 ? 'session is' : 'sessions are'} using it: ${namesOf(names)}. Remove it when ${holders.length === 1 ? 'it ends' : 'they end'}.`,
    'conflict',
    'attachmentInUse',
  );
};

// Drops an attachment from a shared instance (its user, its databases and their copies), then its
// rows; under the instance's lock.
const detachShared = async (
  ctx: AttachmentCtx,
  attachment: ServiceAttachment,
  databases: Array<string>,
): Promise<void> => {
  const definition = ctx.registry.get(attachment.service);
  await ctx.instances.ensureRunning(attachment.instanceId);
  const admin = await ctx.instances.adminTarget(attachment.instanceId);
  const scrub = createRedactor([{ label: 'admin password', value: admin.password }]).text;
  const reserved = await reservedOn(attachment.instanceId, attachment.id);
  try {
    await definition.deprovision(admin, { user: attachment.dbUser, databases, reserved });
  } catch (error) {
    throw new ServicesError(
      `${definition.label} would not drop the attachment's databases and user, so it was kept: ${scrub(reasonOf(error))}`,
      'conflict',
      'provisionFailed',
    );
  }
  await guarded(async () =>
    sequelize.transaction(async (transaction) => deleteRows(transaction, attachment)),
  );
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
  await ctx.withInstance(attachment.instanceId, async () => {
    if (!perProject) return detachShared(ctx, attachment, databases);
    // the instance and its data were this attachment's alone
    return ctx.instances.remove(attachment.instanceId, async (transaction) =>
      deleteRows(transaction, attachment),
    );
  });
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

// The start hook: every attachment of the starting instance provisioned again.
const provisionOnStart = async (
  { instance, definition, admin, signal, redact }: StartedInstance,
  registry: Registry,
): Promise<void> => {
  const rows = await loadAll({ instanceId: instance.id });
  if (rows.length === 0) return;
  const found = await passwordsOf(rows);
  // every password joins the start's redactor before any statement holds one
  redact(passwordEntries(rows, found, registry));
  const all = rows.flatMap(({ databases }) => databases.map(({ name }) => name));
  for (const { attachment, databases } of rows) {
    signal.throwIfAborted();
    const password = found.get(attachment.secretId);
    if (password === undefined) {
      throw new Error(
        `The password of ${definition.label} attachment ${attachment.id} will not open with the hub's key; remove the attachment and attach again`,
      );
    }
    const own = databases.map(({ name }) => name);
    await definition.provision(admin, {
      user: attachment.dbUser,
      password,
      databases: attachment.scope === 'project' ? own : [],
      reserved: all.filter((name) => !own.includes(name)),
    });
  }
};

export const createAttachments = ({ instances, registry }: AttachmentsOptions): Attachments => {
  const withLock = createLocks<string>();
  const ctx: AttachmentCtx = {
    instances,
    registry,
    withProject: async (projectId, work) => withLock(`project:${projectId}`, work),
    withInstance: async (instanceId, work) => withLock(`instance:${instanceId}`, work),
  };
  instances.onStarted(async (started) => provisionOnStart(started, registry));
  return {
    list: async (userId, projectId) => {
      await ownProject(userId, projectId);
      return viewsOf(ctx, await loadAll({ projectId, userId }));
    },
    listAll: async (userId) => viewsOf(ctx, await loadAll({ userId })),
    preview: async (userId, projectId, input) => previewWith(ctx, { userId, projectId, input }),
    attach: async (userId, projectId, input) => attachWith(ctx, { userId, projectId, input }),
    update: async (userId, id, input) => {
      await updateAttachment(ctx, { userId, id, input });
      return oneView(ctx, id);
    },
    detach: async (userId, id) => {
      const found = await ownAttachment(userId, id);
      return ctx.withProject(found.projectId, async () =>
        detachLocked(ctx, await ownAttachment(userId, id)),
      );
    },
    removeProjectAttachments: async (projectId) =>
      ctx.withProject(projectId, async () => {
        const rows = await ServiceAttachment.findAll({
          where: { projectId },
          order: [['id', 'ASC']],
        });
        await refuseLeased(ctx, rows);
        for (const attachment of rows) await detachLocked(ctx, attachment);
      }),
    serviceVariables: async (userId, projectId) =>
      variableViews(
        registry,
        await loadAll({ userId, ...(projectId === null ? {} : { projectId }) }),
      ),
    ctx,
  };
};
