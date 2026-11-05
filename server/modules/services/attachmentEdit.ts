import * as v from 'valibot';
import { sequelize } from '../../database/models';
import type Project from '../../database/models/Project';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceDatabase from '../../database/models/ServiceDatabase';
import ServiceEnvEntry from '../../database/models/ServiceEnvEntry';
import { AttachmentPatchSchema } from '../../../shared/validation/ServiceAttachment';
import type { AttachmentPatch } from '../../../shared/validation/ServiceAttachment';
import { lockProjectEnv } from '../secrets/projectEnvNames';
import { refuseLeased } from './attachmentLeases';
import { databaseRefusals, refuseOnServer } from './attachmentPlan';
import { passwordOf, storeFailure } from './attachmentProvision';
import {
  envRefusals,
  guarded,
  holderOf,
  loadAll,
  namesOf,
  ownAttachment,
  ownProject,
  reasonOf,
  reservedOn,
  reservedOwnersOn,
  scrubberOf,
  takenNames,
  throwRefusals,
  WORK_HOLDER,
} from './attachmentRows';
import type { AttachmentCtx, FieldRefusal, Loaded } from './attachmentRows';
import type { ServiceDefinition } from './definition';
import { plainCause, ServicesError } from './errors';

/*
 * PATCH /service-attachments/:id (ServiceAttachment.ts AttachmentPatch): rename variables, add or
 * remove extras, add and remove databases, in one go and all or nothing. Every refusal is found
 * before anything changes. The service, version and scope never change, and a default variable
 * keeps its kind and stays until the attachment goes.
 *
 * A patch that adds or removes databases does its server work holding a lease on the instance (so
 * its idle timer cannot stop it under the statements), the instance's lock and then the
 * attachment's, under the project's lock the caller holds, and writes the rows inside them. The
 * order is the server first, then the rows, so a row never names a database the server lost:
 * new databases are made, removed ones dropped (with their scratch databases and session copies,
 * never another attachment's nor one the attachment keeps), then the rows are written. When the
 * drop or the rows fail, the server is put back as the rows still have it: the attachment's
 * databases provisioned again and the added ones dropped, so one the drop reached before it failed
 * comes back empty and still owned (the answer names it), never a row pointing at a missing
 * database nor a database on the server no row declares. When putting back fails too, or the hub
 * dies between the drop and the rows, the attachment is left marked failed, so the project's next
 * launch makes its databases again before its agent runs. Removing is refused while a session of the project holds the instance, for the
 * attachment's first database (the default variables carry it, so the attachment always keeps
 * one), and while a variable the patch leaves still carries a removed one, since its row would go
 * with the database's.
 */

interface Judged {
  // entry id or `add.<i>` -> the name it ends with, for the entries the patch names
  changed: Array<{ path: string; envName: string }>;
  refusals: Array<FieldRefusal>;
}

const notHere = (id: number): ServicesError =>
  new ServicesError(`No variable ${id} on this attachment`, 'notFound');

// The removals and renames name this attachment's entries, and a default is never removed.
const checkEntries = (loaded: Loaded, patch: AttachmentPatch): void => {
  const removing = new Set(patch.remove ?? []);
  for (const id of removing) {
    const entry = loaded.entries.find((row) => row.id === id);
    if (entry === undefined) throw notHere(id);
    if (entry.isDefault) {
      throw new ServicesError(
        `${entry.envName} is one of the attachment's own variables; rename it instead, or remove the attachment`,
        'invalid',
        'entryFixed',
      );
    }
  }
  for (const { id } of patch.rename ?? []) {
    if (!loaded.entries.some((row) => row.id === id) || removing.has(id)) throw notHere(id);
  }
};

// The names the attachment ends with that the patch sets, each at its path, plus the names it keeps.
const finalNames = (
  loaded: Loaded,
  patch: AttachmentPatch,
): { changed: Array<{ path: string; envName: string }>; kept: Array<string> } => {
  const removing = new Set(patch.remove ?? []);
  const renamed = new Map(
    (patch.rename ?? []).map(({ id, envName }, index) => [id, { envName, index }]),
  );
  const kept = loaded.entries
    .filter((row) => !removing.has(row.id) && !renamed.has(row.id))
    .map(({ envName }) => envName);
  const changed = [
    ...[...renamed.values()].map(({ envName, index }) => ({ path: `rename.${index}`, envName })),
    ...(patch.add ?? []).map(({ envName }, index) => ({ path: `add.${index}.envName`, envName })),
  ];
  return { changed, kept };
};

/*
 * The refusals of removeDatabases, each at its path: a name the attachment does not have or names
 * twice, its first database, and one a variable still carries after the patch (an entry it keeps,
 * or an extra it adds that names it).
 */
const removalRefusals = (loaded: Loaded, patch: AttachmentPatch): Array<FieldRefusal> => {
  const own = loaded.databases.map(({ name }) => name);
  const removingEntries = new Set(patch.remove ?? []);
  const seen = new Set<string>();
  return (patch.removeDatabases ?? []).flatMap((name, index): Array<FieldRefusal> => {
    const path = `removeDatabases.${index}`;
    const twice = seen.has(name);
    seen.add(name);
    const row = loaded.databases.find((database) => database.name === name);
    if (twice || row === undefined) {
      return [
        {
          path,
          refusal: {
            code: 'databaseFixed',
            message: twice
              ? `"${name}" is listed twice`
              : `"${name}" is not one of this attachment's databases`,
          },
        },
      ];
    }
    if (name === own[0]) {
      return [
        {
          path,
          refusal: {
            code: 'databaseFixed',
            message: `"${name}" is the attachment's first database, which its default variables carry; remove the attachment to drop it`,
          },
        },
      ];
    }
    const carriers = [
      ...loaded.entries
        .filter((entry) => entry.databaseId === row.id && !removingEntries.has(entry.id))
        .map(({ envName }) => envName),
      ...(patch.add ?? [])
        .filter(
          (extra) =>
            (extra.carries === 'database' || extra.carries === 'url') &&
            (extra.database ?? own[0]) === name,
        )
        .map(({ envName }) => envName),
    ];
    if (carriers.length === 0) return [];
    return [
      {
        path,
        refusal: {
          code: 'databaseCarried',
          message: `${namesOf(carriers)} still ${carriers.length === 1 ? 'carries' : 'carry'} "${name}"; point ${carriers.length === 1 ? 'it' : 'them'} at another database or remove ${carriers.length === 1 ? 'it' : 'them'} first`,
        },
      },
    ];
  });
};

const extraRefusals = (
  definition: ServiceDefinition,
  patch: AttachmentPatch,
  databases: ReadonlyArray<string>,
): Array<FieldRefusal> =>
  (patch.add ?? []).flatMap((extra, index): Array<FieldRefusal> => {
    if (extra.carries === 'database' && !definition.hasDatabases) {
      return [
        {
          path: `add.${index}.carries`,
          refusal: { code: 'entryFixed' as const, message: `${definition.label} has no databases` },
        },
      ];
    }
    if (extra.database !== undefined && !databases.includes(extra.database)) {
      return [
        {
          path: `add.${index}.database`,
          refusal: {
            code: 'databaseNameInvalid' as const,
            message: `"${extra.database}" is not one of this attachment's databases`,
          },
        },
      ];
    }
    return [];
  });

const judge = async (
  ctx: AttachmentCtx,
  { loaded, project, patch }: { loaded: Loaded; project: Project; patch: AttachmentPatch },
): Promise<Judged> => {
  const { attachment, databases } = loaded;
  const definition = ctx.registry.get(attachment.service);
  const added = patch.addDatabases ?? [];
  const removed = patch.removeDatabases ?? [];
  if ((added.length > 0 || removed.length > 0) && !definition.hasDatabases) {
    throw new ServicesError(
      `${definition.label} has no databases to add or remove`,
      'invalid',
      'databaseNameInvalid',
    );
  }
  checkEntries(loaded, patch);
  const own = databases.map(({ name }) => name);
  const { changed, kept } = finalNames(loaded, patch);
  const taken = await takenNames(attachment.projectId, attachment.id, ctx.registry);
  const names = [...changed, ...kept.map((envName) => ({ path: '', envName }))];
  return {
    changed,
    refusals: [
      ...databaseRefusals(
        definition,
        { version: attachment.version, scope: attachment.scope, path: 'addDatabases' },
        added,
        { own, reserved: await reservedOwnersOn(attachment.instanceId, attachment.id) },
      ),
      ...envRefusals(names, taken, project.name).filter(({ path }) => path !== ''),
      ...extraRefusals(definition, patch, [...own, ...added]),
      ...removalRefusals(loaded, patch),
    ],
  };
};

/*
 * What a removal's attachment says while its drop runs, written before the drop and replaced by the
 * attachment's own failure once the rows are written or the server is put back. A hub that dies in
 * between leaves it set, so the project's next launch tries the attachment once more
 * (attachmentProvision.ts refuseBroken) and makes its databases again, as its rows still name them.
 */
const UNFINISHED =
  "An edit that removed databases stopped before it finished, when the hub restarted. The next session start makes this attachment's databases again; any the edit had dropped come back empty. Removing the attachment drops its databases instead.";

const quotedNames = (names: ReadonlyArray<string>): string =>
  namesOf(names.map((name) => `"${name}"`));

interface PutBack {
  // the attachment's databases that were missing and were made again, empty
  remade: Array<string>;
  // why making them again failed, or null
  failed: unknown;
}

/*
 * The answer to a removal whose drop or rows failed, once the server was put back as the rows have
 * it, leading with what happened to the data: which databases came back empty, or that none did,
 * or, when putting back failed too, that they may be gone and the attachment is marked broken.
 */
const removalFailed = (
  at: { label: string; scope: 'project' | 'session'; removed: ReadonlyArray<string> },
  { dropError, writeError }: { dropError: unknown; writeError: unknown },
  back: PutBack,
  scrub: (text: string) => string,
): ServicesError => {
  const { label, removed } = at;
  const raw = [dropError ?? writeError, back.failed]
    .filter((error) => error !== null)
    .map((error) => scrub(reasonOf(error)));
  const what =
    dropError === null
      ? `the edit was not saved (${scrub(reasonOf(writeError))})`
      : `${label} did not finish the drop (${plainCause(dropError)})`;
  if (back.failed !== null) {
    return new ServicesError(
      `${quotedNames(removed)} may have lost ${removed.length === 1 ? 'its' : 'their'} data: ${what}, and making the attachment's databases again failed too (${plainCause(back.failed)}). The attachment is marked broken: the next session start makes its databases again, and any that were dropped come back empty. Removing the attachment drops its databases instead.`,
      'conflict',
      'editFailed',
      { detail: raw.join('\n') },
    );
  }
  const gone =
    at.scope === 'session'
      ? " Session copies the drop reached first are gone, and come back empty at their session's next start."
      : '';
  const message =
    back.remade.length > 0
      ? `${quotedNames(back.remade)} lost ${back.remade.length === 1 ? 'its' : 'their'} data: ${what} after dropping ${back.remade.length === 1 ? 'it' : 'them'}, so ${back.remade.length === 1 ? 'it was' : 'they were'} made again, empty. Nothing was removed: the attachment keeps all its databases.${gone}`
      : `Nothing was removed and no database lost its data: ${what}. The attachment keeps its databases.${gone}`;
  // a refusal of the rows keeps the fields it names
  const issues = writeError instanceof ServicesError ? writeError.issues : [];
  return new ServicesError(message, 'conflict', 'editFailed', { issues, detail: raw.join('\n') });
};

/*
 * The server work of a patch that adds or removes databases, then `write` (the rows), under a lease
 * on the instance, the instance's lock and the attachment's (see the header for the order and what
 * a failure puts back). Answers the databases dropped. A drop spares the names the attachment keeps
 * and the ones the same patch adds, and the clean-up's drop of the added ones spares every name the
 * attachment had (definition.ts DropGrant), so `shop_test` beside a removed `shop`, or a first
 * database `shop_main`, is never taken for one of its scratch databases.
 */
const editOnServer = async (
  ctx: AttachmentCtx,
  loaded: Loaded,
  { added, removed }: { added: ReadonlyArray<string>; removed: ReadonlyArray<string> },
  write: (failure: { restore: string | null } | null) => Promise<void>,
): Promise<Array<string>> => {
  const { attachment, databases } = loaded;
  const definition = ctx.registry.get(attachment.service);
  const label = `${definition.label} ${attachment.version}`;
  const lease = ctx.instances.holdLeases(
    [attachment.instanceId],
    holderOf(attachment.projectId, WORK_HOLDER),
  );
  try {
    return await ctx.withInstance(attachment.instanceId, async () => {
      await ctx.instances.ensureRunning(attachment.instanceId);
      const password = await passwordOf(ctx, loaded);
      const admin = await ctx.instances.adminTarget(attachment.instanceId);
      const scrub = scrubberOf(admin, password);
      if (added.length > 0) {
        await refuseOnServer(definition, admin, attachment.instanceId, {
          list: added,
          path: 'addDatabases',
          except: attachment.id,
          user: attachment.dbUser,
        });
      }
      const reserved = await reservedOn(attachment.instanceId, attachment.id);
      const own = databases.map(({ name }) => name);
      const user = attachment.dbUser;
      // a session-scoped attachment's databases are made per session, at its launch
      const made = (list: ReadonlyArray<string>): ReadonlyArray<string> =>
        attachment.scope === 'project' ? list : [];
      return ctx.withAttachment(attachment.id, async () => {
        if (added.length > 0) {
          try {
            await definition.provision(admin, {
              user,
              password,
              databases: made([...own, ...added]),
              reserved,
            });
          } catch (error) {
            throw new ServicesError(
              `Nothing changed: ${label} would not make ${quotedNames(added)} (${plainCause(error)}).`,
              'conflict',
              'editFailed',
              { detail: scrub(reasonOf(error)) },
            );
          }
        }
        // the server as the rows still have it: every database the attachment has made again (one
        // a failed drop reached comes back empty), then the added ones dropped
        const putBack = async (): Promise<PutBack> => {
          const back: PutBack = { remade: [], failed: null };
          if (removed.length > 0) {
            try {
              const report = await definition.provision(admin, {
                user,
                password,
                databases: made(own),
                reserved,
              });
              back.remade = report.databasesCreated.filter((name) => own.includes(name));
            } catch (error) {
              back.failed = error;
            }
          }
          if (made(added).length > 0) {
            await definition
              .dropDatabases(admin, { user, databases: made(added), keep: own, reserved })
              .catch((error: unknown) => {
                // left on the server with no row: .claude/plans/parked.md, "An edit's crash window
                // leaves a live user granted a database with no row"
                console.error(
                  `Dropping a failed edit's new databases failed: ${scrub(reasonOf(error))}`,
                );
              });
          }
          return back;
        };
        const restore = removed.length > 0 ? { restore: attachment.failure } : null;
        if (restore !== null) await storeUnpublished(attachment.id, UNFINISHED);
        let dropError: unknown = null;
        try {
          let dropped: Array<string> = [];
          if (removed.length > 0) {
            try {
              dropped = await definition.dropDatabases(admin, {
                user,
                databases: removed,
                keep: [...own.filter((name) => !removed.includes(name)), ...added],
                reserved,
              });
            } catch (error) {
              dropError = error;
              throw error;
            }
          }
          await write(restore);
          return dropped;
        } catch (error) {
          const back = await putBack();
          if (restore === null) throw error;
          const failed = removalFailed(
            { label, scope: attachment.scope, removed },
            { dropError, writeError: error },
            back,
            scrub,
          );
          await storeFailure(
            ctx,
            attachment.id,
            back.failed === null
              ? restore.restore
              : `${failed.message} ${failed.detail ?? ''}`.trim(),
          );
          // a refusal of the rows (a name another writer took meanwhile) keeps its own code when
          // nothing was lost
          if (dropError === null && back.failed === null && back.remade.length === 0) throw error;
          throw failed;
        }
      });
    });
  } finally {
    lease.release();
  }
};

// Writes an attachment's failure without pushing it: the edit's marker, which a client is shown only
// when the edit never finishes (a reload reads it).
const storeUnpublished = async (attachmentId: number, failure: string | null): Promise<void> => {
  await ServiceAttachment.update({ failure }, { where: { id: attachmentId }, silent: true });
};

// The rows of an edit, in one transaction; `failure`, when set, is the attachment's own failure,
// put back over the removal's marker (UNFINISHED) in the same commit.
const writeEdit = async (
  ctx: AttachmentCtx,
  {
    loaded,
    project,
    patch,
    judged,
  }: { loaded: Loaded; project: Project; patch: AttachmentPatch; judged: Judged },
  failure: { restore: string | null } | null,
): Promise<void> =>
  guarded(async () =>
    sequelize.transaction(async (transaction) => {
      const { attachment, databases } = loaded;
      const { id } = attachment;
      await lockProjectEnv(transaction, attachment.projectId);
      const again = await takenNames(attachment.projectId, id, ctx.registry, transaction);
      throwRefusals(envRefusals(judged.changed, again, project.name));
      const added = patch.addDatabases ?? [];
      const removed = new Set(patch.removeDatabases ?? []);
      // after the highest position, so a gap a removal left is never taken twice
      const next = Math.max(-1, ...databases.map(({ position }) => position)) + 1;
      const made = await ServiceDatabase.bulkCreate(
        added.map((name, index) => ({
          attachmentId: id,
          instanceId: attachment.instanceId,
          name,
          position: next + index,
        })),
        { transaction, returning: true },
      );
      const all = [...databases.filter(({ name }) => !removed.has(name)), ...made];
      const dbId = (name: string | undefined): number | null =>
        all.find((row) => row.name === (name ?? all[0]?.name))?.id ?? null;
      const removing = patch.remove ?? [];
      if (removing.length > 0) {
        await ServiceEnvEntry.destroy({ where: { id: removing, attachmentId: id }, transaction });
      }
      if (removed.size > 0) {
        const ids = databases.filter(({ name }) => removed.has(name)).map((row) => row.id);
        // a variable's row would go with its database's (ON DELETE CASCADE): judge refused that,
        // and this keeps a slip from deleting one silently
        if ((await ServiceEnvEntry.count({ where: { databaseId: ids }, transaction })) > 0) {
          throw new ServicesError(
            'A variable still carries a database being removed',
            'conflict',
            'databaseCarried',
          );
        }
        await ServiceDatabase.destroy({ where: { id: ids, attachmentId: id }, transaction });
      }
      // two steps, so names swapped between two entries never meet the unique key
      const renames = patch.rename ?? [];
      for (const { id: entryId } of renames) {
        await ServiceEnvEntry.update(
          { envName: `_RENAMING_${entryId}` },
          { where: { id: entryId, attachmentId: id }, transaction },
        );
      }
      for (const { id: entryId, envName } of renames) {
        await ServiceEnvEntry.update(
          { envName, updatedAt: new Date() },
          { where: { id: entryId, attachmentId: id }, transaction },
        );
      }
      await ServiceEnvEntry.bulkCreate(
        (patch.add ?? []).map((extra) => ({
          attachmentId: id,
          projectId: attachment.projectId,
          envName: extra.envName,
          carries: extra.carries,
          databaseId:
            extra.carries === 'database' || extra.carries === 'url' ? dbId(extra.database) : null,
          isDefault: false,
          label: extra.label ?? null,
        })),
        { transaction },
      );
      await ServiceAttachment.update(
        { updatedAt: new Date(), ...(failure === null ? {} : { failure: failure.restore }) },
        { where: { id }, transaction },
      );
    }),
  );

// Applies a patch; answers the databases it dropped on the service.
export const updateAttachment = async (
  ctx: AttachmentCtx,
  { userId, id, input }: { userId: number; id: number; input: unknown },
): Promise<Array<string>> => {
  const patch = v.parse(AttachmentPatchSchema, input);
  const found = await ownAttachment(userId, id);
  const project = await ownProject(userId, found.projectId);
  return ctx.withProject(found.projectId, async () => {
    const [loaded] = await loadAll({ id, userId });
    if (loaded === undefined) throw new ServicesError('No such service attachment', 'notFound');
    const judged = await judge(ctx, { loaded, project, patch });
    throwRefusals(judged.refusals);
    const added = patch.addDatabases ?? [];
    const removed = patch.removeDatabases ?? [];
    if (removed.length > 0) {
      await refuseLeased(ctx, [loaded.attachment], 'Remove the database');
    }
    const write = async (failure: { restore: string | null } | null): Promise<void> =>
      writeEdit(ctx, { loaded, project, patch, judged }, failure);
    if (added.length === 0 && removed.length === 0) {
      await write(null);
      return [];
    }
    return editOnServer(ctx, loaded, { added, removed }, write);
  });
};
