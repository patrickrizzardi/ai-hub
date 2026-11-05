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
import { passwordOf } from './attachmentProvision';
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
  scrubberOf,
  takenNames,
  throwRefusals,
  WORK_HOLDER,
} from './attachmentRows';
import type { AttachmentCtx, FieldRefusal, Loaded } from './attachmentRows';
import type { ServiceDefinition } from './definition';
import { ServicesError } from './errors';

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
 * never another attachment's), then the rows are written. When the drop or the rows fail, the
 * server is put back as the rows still have it: the added databases are dropped and the
 * attachment's databases provisioned again, so one the drop reached before it failed comes back
 * empty and still owned, never a row pointing at a missing database nor a database on the server
 * no row declares. Removing is refused while a session of the project holds the instance, for the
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
        { own, reserved: await reservedOn(attachment.instanceId, attachment.id) },
      ),
      ...envRefusals(names, taken, project.name).filter(({ path }) => path !== ''),
      ...extraRefusals(definition, patch, [...own, ...added]),
      ...removalRefusals(loaded, patch),
    ],
  };
};

/*
 * The server work of a patch that adds or removes databases, then `write` (the rows), under a lease
 * on the instance, the instance's lock and the attachment's (see the header for the order and what
 * a failure puts back). Answers the databases dropped.
 */
const editOnServer = async (
  ctx: AttachmentCtx,
  loaded: Loaded,
  { added, removed }: { added: ReadonlyArray<string>; removed: ReadonlyArray<string> },
  write: () => Promise<void>,
): Promise<Array<string>> => {
  const { attachment, databases } = loaded;
  const definition = ctx.registry.get(attachment.service);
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
      // a session-scoped attachment's databases are made per session, at its launch
      const made = (list: ReadonlyArray<string>): ReadonlyArray<string> =>
        attachment.scope === 'project' ? list : [];
      return ctx.withAttachment(attachment.id, async () => {
        if (added.length > 0) {
          try {
            await definition.provision(admin, {
              user: attachment.dbUser,
              password,
              databases: made([...own, ...added]),
              reserved,
            });
          } catch (error) {
            throw new ServicesError(
              `${definition.label} refused the new databases, so nothing changed: ${scrub(reasonOf(error))}`,
              'conflict',
              'editFailed',
            );
          }
        }
        // the server as the rows still have it: the added databases gone, every database the
        // attachment has made again (one a failed drop reached comes back empty)
        const putBack = async (): Promise<void> => {
          try {
            if (made(added).length > 0) {
              await definition.dropDatabases(admin, {
                user: attachment.dbUser,
                databases: made(added),
                reserved,
              });
            }
            if (removed.length > 0) {
              await definition.provision(admin, {
                user: attachment.dbUser,
                password,
                databases: made(own),
                reserved,
              });
            }
          } catch (error) {
            // the next start's hook provisions the attachment's databases again
            console.error(
              `Putting back a failed edit's databases failed: ${scrub(reasonOf(error))}`,
            );
          }
        };
        try {
          let dropped: Array<string> = [];
          if (removed.length > 0) {
            try {
              dropped = await definition.dropDatabases(admin, {
                user: attachment.dbUser,
                databases: removed,
                reserved,
              });
            } catch (error) {
              throw new ServicesError(
                `${definition.label} would not drop ${namesOf(removed.map((name) => `"${name}"`))}, so the attachment keeps its databases (one dropped before the refusal is made again, empty): ${scrub(reasonOf(error))}`,
                'conflict',
                'editFailed',
              );
            }
          }
          await write();
          return dropped;
        } catch (error) {
          await putBack();
          throw error;
        }
      });
    });
  } finally {
    lease.release();
  }
};

const writeEdit = async (
  ctx: AttachmentCtx,
  {
    loaded,
    project,
    patch,
    judged,
  }: { loaded: Loaded; project: Project; patch: AttachmentPatch; judged: Judged },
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
      await ServiceAttachment.update({ updatedAt: new Date() }, { where: { id }, transaction });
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
    const write = async (): Promise<void> => writeEdit(ctx, { loaded, project, patch, judged });
    if (added.length === 0 && removed.length === 0) {
      await write();
      return [];
    }
    return editOnServer(ctx, loaded, { added, removed }, write);
  });
};
