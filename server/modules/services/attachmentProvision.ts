import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceDatabase from '../../database/models/ServiceDatabase';
import type { AttachmentFailureKind } from '../../../shared/validation/ServiceAttachment';
import type { RedactionEntry } from '../secrets/redact';
import { credentialsOf, loadAll, passwordEntries, reasonOf, scrubberOf } from './attachmentRows';
import type { AttachmentCtx, Loaded } from './attachmentRows';
import { publishViews } from './attachmentViews';
import type { AdminTarget, ServiceDefinition } from './definition';
import { isAdminRefusedCause, plainCause, removalEffect, ServicesError } from './errors';
import { insertServiceSecret, openServiceSecrets } from '../secrets/serviceSecrets';
import { generatePassword } from './definition';
import type { StartedInstance } from './instances';

/*
 * Making each attachment's user and databases on its instance (definition.ts provision), one
 * attachment at a time and each on its own: on every start of the instance (the start hook), and
 * at a launch of the project or a services_start (ensureServed) only for an attachment whose rows
 * are not marked `provisioned`: one a crash left between writing its rows and making their users,
 * or whose last provisioning failed. Rows are always written before their users are made (an
 * attach, an edit that adds databases), so a user on a server always has a row that names it. One attachment that
 * cannot be made (its password will not open with the hub's key, the service refuses its user) is
 * recorded on its row as `failure`, scrubbed of its password and the admin password, logged, and
 * pushed, and the start goes on: the instance runs, and its owner can still read it, start, stop
 * and wipe it or remove the attachment. A launch of the broken attachment's project tries it again
 * and fails with its reason (attachmentBroken).
 *
 * Every database has a user and a password of its own (attachmentRows.ts credentialsOf), each
 * provisioned to reach that database alone; a database whose password was never sealed (a row
 * migration 89 filled) gets one sealed before its user is made, and keeps it from then on, so
 * provisioning twice leaves the same users, grants and passwords.
 *
 * Each runs under the attachment's lock (attachmentRows.ts AttachmentCtx), which a detach holds
 * from its drop on the server to its rows' delete, and reads its row again once it holds it: a
 * start that loaded the attachment before a detach dropped it finds no row and makes nothing.
 */

/*
 * An attachment's stored failure (AttachmentView failure and failureKind): the cause alone, in
 * plain words, a clause the client puts after "could not be made:", and which kind it is; what
 * happens next is the client's to say, by the kind. The cause holds no driver text: no address, no
 * port, no user name (plainCause words it; the server's own line goes to the log, scrubbed).
 */
export interface AttachmentFailure {
  kind: AttachmentFailureKind;
  cause: string;
}

// The cause a password that will not open is stored with.
const PASSWORD_CAUSE =
  "its password will not open with the hub's key, so the hub cannot sign in as the project's user.";

/*
 * What can be done about a stored failure, by its kind, for whoever reads it: `launch` is the
 * owner reading why a turn did not start, `agent` is the session reading a hub tool's answer. Both
 * end on the same fact of what removing the attachment deletes (errors.ts removalEffect), so no
 * message says less than the removal does.
 */
export const cureOf = (
  definition: Pick<ServiceDefinition, 'label' | 'hasDatabases'>,
  kind: AttachmentFailureKind,
  reader: 'launch' | 'agent',
  cause: string,
): string => {
  const effect = removalEffect(definition);
  if (kind === 'provision' && isAdminRefusedCause(cause)) {
    return reader === 'agent'
      ? `Trying again will not help: only the owner can cure it, by wiping the instance, which deletes all its data. Do not change the admin password.`
      : `Trying again will not help: wipe the instance, which deletes all its data.`;
  }
  if (kind === 'password') {
    return reader === 'agent'
      ? `Trying again will not help: only the owner can cure it, by removing the attachment and attaching it again; ${effect}.`
      : `Trying again will not help: remove the attachment and attach it again; ${effect}.`;
  }
  return reader === 'agent'
    ? `services_start tries again, and so does the start of your next step. The other way out is the owner's; ${effect}.`
    : `The next session start tries once more. The other way out: ${effect}.`;
};

/*
 * Seals a password for each of the attachment's databases that has none (a row migration 89
 * filled), in one transaction, and reloads `loaded.databases`. The rows are read again under a row
 * lock, so of two callers at once (a start hook and a launch), or a caller holding rows read before
 * another sealed them, the second finds them sealed and seals nothing: both use the same password.
 */
const sealMissing = async (loaded: Loaded, label: string): Promise<void> => {
  const { attachment } = loaded;
  if (loaded.databases.every(({ secretId }) => secretId !== null)) return;
  await sequelize.transaction(async (transaction) => {
    const unsealed = await ServiceDatabase.findAll({
      where: { attachmentId: attachment.id, secretId: { [Op.is]: null } },
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    for (const row of unsealed) {
      const secret = await insertServiceSecret(transaction, {
        userId: attachment.userId,
        projectId: attachment.projectId,
        name: `${label} password (database ${row.id})`,
        value: generatePassword(),
      });
      await ServiceDatabase.update({ secretId: secret.id }, { where: { id: row.id }, transaction });
    }
  });
  loaded.databases.splice(
    0,
    loaded.databases.length,
    ...(await ServiceDatabase.findAll({
      where: { attachmentId: attachment.id },
      order: [['position', 'ASC']],
    })),
  );
};

/*
 * Every password of one attachment, by its user: the attachment's own and each database's, sealing
 * any database's that is not yet (sealMissing). Throws attachmentBroken, naming the attachment, when
 * one will not open.
 */
export const passwordsOf = async (
  ctx: AttachmentCtx,
  loaded: Loaded,
): Promise<Map<string, string>> => {
  const { attachment } = loaded;
  const definition = ctx.registry.get(attachment.service);
  const label = `${definition.label} ${attachment.version}`;
  const broken = (): ServicesError =>
    new ServicesError(
      `A password of the ${label} attachment will not open with the hub's key, so the hub cannot sign in as the project's user. ${cureOf(definition, 'password', 'launch', PASSWORD_CAUSE)}`,
      'conflict',
      'attachmentBroken',
    );
  await sealMissing(loaded, label);
  try {
    const credentials = credentialsOf(loaded);
    const ids = credentials.flatMap(({ secretId }) => (secretId === null ? [] : [secretId]));
    const found = await openServiceSecrets(attachment.userId, ids);
    const out = new Map<string, string>();
    for (const { user, secretId } of credentials) {
      const value = secretId === null ? undefined : found.get(secretId);
      if (value === undefined) throw broken();
      out.set(user, value);
    }
    return out;
  } catch (error) {
    if (error instanceof ServicesError) throw error;
    throw broken();
  }
};

export const markProvisioned = async (
  attachmentId: number,
  provisioned: boolean,
  transaction?: Transaction,
): Promise<void> => {
  await ServiceAttachment.update(
    { provisioned },
    {
      where: { id: attachmentId },
      silent: true,
      ...(transaction === undefined ? {} : { transaction }),
    },
  );
};

// The row's columns for a failure (null: none).
export const failureColumns = (
  failure: AttachmentFailure | null,
): { failure: string | null; failureKind: AttachmentFailureKind | null } => ({
  failure: failure?.cause ?? null,
  failureKind: failure?.kind ?? null,
});

// The failure a row holds now, or null.
export const failureOf = (row: ServiceAttachment): AttachmentFailure | null =>
  row.failure === null ? null : { kind: row.failureKind ?? 'provision', cause: row.failure };

/*
 * Stores an attachment's failure (null: it was made), scrubbed by the caller, and pushes its view.
 * A failure set tells the owner; the project's next launch provisions it again (ensureServed). Never
 * throws: a database error here is logged, and the work it reports on goes on (the row keeps its
 * last outcome until the next try).
 */
export const storeFailure = async (
  ctx: AttachmentCtx,
  attachmentId: number,
  failure: AttachmentFailure | null,
): Promise<void> => {
  try {
    await ServiceAttachment.update(failureColumns(failure), {
      where: { id: attachmentId },
      silent: true,
    });
    await publishViews(ctx, await loadAll({ id: attachmentId }));
  } catch (error) {
    console.error(
      `Recording service attachment ${attachmentId}'s provisioning outcome failed: ${reasonOf(error)}`,
    );
  }
};

// storeFailure, when the outcome changed.
const recordFailure = async (
  ctx: AttachmentCtx,
  loaded: Loaded,
  failure: AttachmentFailure | null,
): Promise<void> => {
  const was = failureOf(loaded.attachment);
  if (was?.cause === failure?.cause && was?.kind === failure?.kind) return;
  await storeFailure(ctx, loaded.attachment.id, failure);
};

// The cause stored when the attachment's rows could not be read: the database's own line is logged.
const UNREADABLE_CAUSE = "its rows could not be read from the hub's database.";

// The attachment with its rows, read under its lock, or null when it was detached meanwhile; throws
// when they cannot be read, after logging why.
const reload = async (attachmentId: number): Promise<Loaded | null | 'unreadable'> => {
  try {
    const [loaded] = await loadAll({ id: attachmentId });
    return loaded ?? null;
  } catch (error) {
    console.error(
      `Service attachment ${attachmentId} could not be provisioned: its rows could not be read: ${reasonOf(error)}`,
    );
    return 'unreadable';
  }
};

/*
 * Makes one attachment's user and databases on its running instance; returns null when they were
 * made, or the scrubbed failure they were not (AttachmentFailure), which is stored on the row
 * either way. A reason the row could not even be read is answered as a provision failure. `redact` takes
 * the password before any statement holds it (a start's redactor). Under the attachment's lock.
 * Never throws, so an attachment's database error does not fail its instance's start.
 */
export const provisionAttachment = async (
  ctx: AttachmentCtx,
  attachmentId: number,
  {
    admin,
    redact,
  }: { admin: AdminTarget; redact: (entries: ReadonlyArray<RedactionEntry>) => void },
): Promise<AttachmentFailure | null> =>
  ctx.withAttachment(attachmentId, async () => {
    // read under the lock: a detach that finished meanwhile left no row
    const loaded = await reload(attachmentId);
    if (loaded === null) return null;
    if (loaded === 'unreadable') return { kind: 'provision', cause: UNREADABLE_CAUSE };
    const { attachment } = loaded;
    const definition = ctx.registry.get(attachment.service);
    let passwords: Map<string, string> | null = null;
    try {
      passwords = await passwordsOf(ctx, loaded);
      redact(passwordEntries([loaded], passwords, ctx.registry));
      await provisionUsers(definition, admin, loaded, passwords);
      await markProvisioned(attachment.id, true);
      await recordFailure(ctx, loaded, null);
      return null;
    } catch (error) {
      const scrub = scrubberOf(admin, passwords?.values() ?? [], `${definition.label} password`);
      // no passwords: one would not open (passwordsOf), which no retry cures
      const failure: AttachmentFailure =
        passwords === null
          ? { kind: 'password', cause: PASSWORD_CAUSE }
          : { kind: 'provision', cause: `${plainCause(error)}.` };
      // the server's own line (an address, a port, a user name) stays in the log, scrubbed of the
      // passwords; the stored cause is the plain one
      console.error(
        `Service attachment ${attachment.id} (project ${attachment.projectId}, ${definition.label} ${attachment.version}) could not be provisioned: ${failure.cause} ${scrub(reasonOf(error))}`,
      );
      await recordFailure(ctx, loaded, failure);
      return failure;
    }
  });

export const provisionRows = async (
  ctx: AttachmentCtx,
  attachmentId: number,
  admin: AdminTarget,
): Promise<void> =>
  ctx.withAttachment(attachmentId, async () => {
    const [loaded] = await loadAll({ id: attachmentId });
    if (loaded === undefined) throw new Error(`Service attachment ${attachmentId} has no row`);
    const definition = ctx.registry.get(loaded.attachment.service);
    await provisionUsers(definition, admin, loaded, await passwordsOf(ctx, loaded));
    await markProvisioned(attachmentId, true);
  });

// A password passwordsOf did not answer for a user: the attachment cannot be served.
export const missingPassword = (definition: ServiceDefinition, label: string): ServicesError =>
  new ServicesError(
    `A password of the ${label} attachment is missing, so the hub cannot sign in as one of its users. ${cureOf(definition, 'password', 'launch', PASSWORD_CAUSE)}`,
    'conflict',
    'attachmentBroken',
  );

/*
 * The one step that makes an attachment usable, run by everything about to rely on its users (the
 * start hook, a launch, services_start, an edit before it acts, an attach after it creates): each
 * user exists with its sealed password, and each database is its own user's alone, whatever held
 * it before (definition.ts ProjectGrant: the attachment's own user before each database had its
 * own, or a user a crashed attach left). Driven by the rows, never by what the server held, so it
 * converges from any state and running it again changes nothing. A session-scoped attachment's
 * databases are made per session, so its users get none here. `passwords` is passwordsOf's.
 * Answers the databases it created.
 */
export const provisionUsers = async (
  definition: ServiceDefinition,
  admin: AdminTarget,
  loaded: Loaded,
  passwords: ReadonlyMap<string, string>,
): Promise<Array<string>> => {
  const { attachment } = loaded;
  const created: Array<string> = [];
  for (const { user, database } of credentialsOf(loaded)) {
    const password = passwords.get(user);
    if (password === undefined) {
      throw missingPassword(definition, `${definition.label} ${attachment.version}`);
    }
    const own = database === null ? [] : [database.name];
    const report = await definition.provision(admin, {
      user,
      password,
      databases: attachment.scope === 'project' ? own : [],
    });
    created.push(...report.databasesCreated);
  }
  return created;
};

// The start hook: the starting instance's attachment made again (one per instance).
export const provisionOnStart = async (
  ctx: AttachmentCtx,
  { instance, admin, signal, redact }: StartedInstance,
): Promise<void> => {
  const rows = await loadAll({ instanceId: instance.id });
  for (const { attachment } of rows) {
    signal.throwIfAborted();
    await provisionAttachment(ctx, attachment.id, { admin, redact });
  }
};

/*
 * For a launch and services_start, once the instances run: each of these attachments that is not
 * marked provisioned, or holds a failure, is provisioned (provisionUsers, under its lock), so no
 * launch hands out a user the server lacks, and one that cannot be made fails the launch with its
 * reason. A marked one is not touched: the instance's start hook makes its users again whenever the
 * server was made again, and every change to its rows makes its own users before it marks them. The
 * mark is read now, not from `rows`, which a start's hook may have marked since they were read.
 */
export const ensureServed = async (
  ctx: AttachmentCtx,
  rows: ReadonlyArray<Loaded>,
): Promise<void> => {
  if (rows.length === 0) return;
  const due = new Set(
    (
      await ServiceAttachment.findAll({
        where: {
          id: rows.map(({ attachment }) => attachment.id),
          [Op.or]: [{ provisioned: false }, { failure: { [Op.not]: null } }],
        },
        attributes: ['id'],
      })
    ).map(({ id }) => id),
  );
  for (const { attachment } of rows) {
    if (!due.has(attachment.id)) continue;
    const definition = ctx.registry.get(attachment.service);
    const admin = await ctx.instances.adminTarget(attachment.instanceId);
    const failure = await provisionAttachment(ctx, attachment.id, {
      admin,
      redact: () => undefined,
    });
    if (failure !== null) {
      throw new ServicesError(
        `The ${definition.label} ${attachment.version} attachment is not usable, and making it again for this session failed: ${failure.cause} ${cureOf(definition, failure.kind, 'launch', failure.cause)}`,
        'conflict',
        'attachmentBroken',
      );
    }
  }
};
