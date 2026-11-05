import ServiceAttachment from '../../database/models/ServiceAttachment';
import type { AttachmentFailureKind } from '../../../shared/validation/ServiceAttachment';
import type { RedactionEntry } from '../secrets/redact';
import { createRedactor } from '../secrets/redact';
import { loadAll, passwordEntries, reasonOf, reservedOn } from './attachmentRows';
import type { AttachmentCtx, Loaded } from './attachmentRows';
import { publishViews } from './attachmentViews';
import type { AdminTarget, ServiceDefinition } from './definition';
import { plainCause, removalEffect, ServicesError } from './errors';
import { openServiceSecrets } from '../secrets/serviceSecrets';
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

// One attachment's password; throws attachmentBroken, naming it, when it will not open.
export const passwordOf = async (ctx: AttachmentCtx, loaded: Loaded): Promise<string> => {
  const { attachment } = loaded;
  const definition = ctx.registry.get(attachment.service);
  const label = `${definition.label} ${attachment.version}`;
  const broken = (): ServicesError =>
    new ServicesError(
      `The password of the ${label} attachment will not open with the hub's key, so the hub cannot sign in as the project's user. ${cureOf(definition, 'password', 'launch')}`,
      'conflict',
      'attachmentBroken',
    );
  try {
    const found = (await openServiceSecrets(attachment.userId, [attachment.secretId])).get(
      attachment.secretId,
    );
    if (found === undefined) throw broken();
    return found;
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
    const { attachment, databases } = loaded;
    const definition = ctx.registry.get(attachment.service);
    let password: string | null = null;
    try {
      password = await passwordOf(ctx, loaded);
      redact(passwordEntries([loaded], new Map([[attachment.secretId, password]]), ctx.registry));
      const own = databases.map(({ name }) => name);
      await definition.provision(admin, {
        user: attachment.dbUser,
        password,
        databases: attachment.scope === 'project' ? own : [],
        reserved: await reservedOn(attachment.instanceId, attachment.id),
      });
      await recordFailure(ctx, loaded, null);
      return null;
    } catch (error) {
      const scrub = createRedactor([
        { label: 'admin password', value: admin.password },
        ...(password === null ? [] : [{ label: `${definition.label} password`, value: password }]),
      ]).text;
      // no password: it would not open (passwordOf), which no retry cures
      const failure: AttachmentFailure =
        password === null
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
 * For a launch, once the instances run: each of these attachments whose last provisioning failed
 * is tried once more, and one that fails again fails the launch with its reason.
 */
export const refuseBroken = async (
  ctx: AttachmentCtx,
  rows: ReadonlyArray<Loaded>,
): Promise<void> => {
  const fresh = await ServiceAttachment.findAll({
    where: { id: rows.map(({ attachment }) => attachment.id) },
    attributes: ['id', 'failure', 'instanceId', 'service', 'version'],
  });
  for (const row of fresh) {
    if (row.failure === null) continue;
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
