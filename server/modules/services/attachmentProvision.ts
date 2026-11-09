import { Op } from 'sequelize';
import { sequelize } from '../../database/models';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceDatabase from '../../database/models/ServiceDatabase';
import type { AttachmentFailureKind } from '../../../shared/validation/ServiceAttachment';
import type { RedactionEntry } from '../secrets/redact';
import { createRedactor } from '../secrets/redact';
import { credentialsOf, loadAll, passwordEntries, reasonOf, reservedOn } from './attachmentRows';
import type { AttachmentCtx, Loaded } from './attachmentRows';
import { publishViews } from './attachmentViews';
import type { AdminTarget, ServiceDefinition } from './definition';
import { plainCause, removalEffect, ServicesError } from './errors';
import { insertServiceSecret, openServiceSecrets } from '../secrets/serviceSecrets';
import { generatePassword } from './definition';
import type { StartedInstance } from './instances';

/*
 * Making each attachment's user and databases on its instance (definition.ts provision), one
 * attachment at a time and each on its own: on every start of the instance (the start hook), and
 * again at a launch of the project while the attachment's last try failed. One attachment that
 * cannot be made (its password will not open with the hub's key, the service refuses its user) is
 * recorded on its row as `failure`, scrubbed of its password and the admin password, logged, and
 * pushed, and the start goes on: the instance runs and serves every other attachment, so one
 * project's broken attachment never stops a shared server for the rest, and detaching it (which
 * needs the server running) still works. A launch of the broken attachment's project tries it once
 * more and fails with its reason (attachmentBroken); other projects' launches are unaffected.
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
  definition: Pick<ServiceDefinition, 'label' | 'isolation' | 'hasDatabases'>,
  kind: AttachmentFailureKind,
  reader: 'launch' | 'agent',
): string => {
  const effect = removalEffect(definition);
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
      `A password of the ${label} attachment will not open with the hub's key, so the hub cannot sign in as the project's user. ${cureOf(definition, 'password', 'launch')}`,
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
 * A failure set makes the project's next launch try the attachment once more (refuseBroken). Never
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
 * Never throws, so one attachment's database error does not fail a shared server's start.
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
      await recordFailure(ctx, loaded, null);
      return null;
    } catch (error) {
      const scrub = createRedactor([
        { label: 'admin password', value: admin.password },
        ...[...(passwords?.values() ?? [])].map((value) => ({
          label: `${definition.label} password`,
          value,
        })),
      ]).text;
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

/*
 * Provisions each of the attachment's users on its running server: the first database's (the
 * attachment's own user), then each other database's, each granted its one database (none for a
 * session-scoped attachment, whose databases are made per session). Each database other than the
 * first is also taken from the attachment's own user wherever that user still holds it (definition.ts
 * ProjectGrant takeOver), a no-op once it has moved. `passwords` is passwordsOf's. Answers the
 * databases it created.
 */
export const provisionUsers = async (
  definition: ServiceDefinition,
  admin: AdminTarget,
  loaded: Loaded,
  passwords: ReadonlyMap<string, string>,
): Promise<Array<string>> => {
  const { attachment, databases } = loaded;
  const created: Array<string> = [];
  const reserved = await reservedOn(attachment.instanceId, attachment.id);
  const names = databases.map(({ name }) => name);
  for (const { user, database } of credentialsOf(loaded)) {
    const password = passwords.get(user);
    if (password === undefined) throw new Error(`No password for ${user}`);
    const own = database === null ? [] : [database.name];
    const report = await definition.provision(admin, {
      user,
      password,
      databases: attachment.scope === 'project' ? own : [],
      reserved,
      ...(database === null || user === attachment.dbUser
        ? {}
        : {
            takeOver: {
              from: attachment.dbUser,
              databases: own,
              keep: names.filter((name) => name !== database.name),
            },
          }),
    });
    created.push(...report.databasesCreated);
  }
  return created;
};

// The start hook: every attachment of the starting instance made again, each on its own.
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
 * For a launch, once the instances run: each of these attachments whose last provisioning failed,
 * or that has a database whose own user was never made (no sealed password: a row migration 89
 * filled, on an instance that has not started since), is provisioned once more, and one that fails
 * fails the launch with its reason, so no launch hands out credentials of a user the server lacks.
 */
export const refuseBroken = async (
  ctx: AttachmentCtx,
  rows: ReadonlyArray<Loaded>,
): Promise<void> => {
  const ids = rows.map(({ attachment }) => attachment.id);
  const fresh = await ServiceAttachment.findAll({
    where: { id: ids },
    attributes: ['id', 'failure', 'instanceId', 'service', 'version'],
  });
  // a database with no sealed password has never had its own user made (migration 89's rows)
  const unsealed = new Set(
    (
      await ServiceDatabase.findAll({
        where: { attachmentId: ids, secretId: { [Op.is]: null } },
        attributes: ['attachmentId'],
      })
    ).map(({ attachmentId }) => attachmentId),
  );
  for (const row of fresh) {
    if (row.failure === null && !unsealed.has(row.id)) continue;
    const definition = ctx.registry.get(row.service);
    const admin = await ctx.instances.adminTarget(row.instanceId);
    const failure = await provisionAttachment(ctx, row.id, { admin, redact: () => undefined });
    if (failure !== null) {
      throw new ServicesError(
        `The ${definition.label} ${row.version} attachment is not usable, and trying it again for this session failed: ${failure.cause} ${cureOf(definition, failure.kind, 'launch')}`,
        'conflict',
        'attachmentBroken',
      );
    }
  }
};
