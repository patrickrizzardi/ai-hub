import * as v from 'valibot';
import { sequelize } from '../../database/models';
import type Project from '../../database/models/Project';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceDatabase from '../../database/models/ServiceDatabase';
import ServiceEnvEntry from '../../database/models/ServiceEnvEntry';
import { AttachmentPatchSchema } from '../../../shared/validation/ServiceAttachment';
import type { AttachmentPatch } from '../../../shared/validation/ServiceAttachment';
import { lockProjectEnv } from '../secrets/projectEnvNames';
import { databaseRefusals, refuseOnServer } from './attachmentPlan';
import { passwordOf } from './attachmentProvision';
import {
  envRefusals,
  guarded,
  holderOf,
  loadAll,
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
 * remove extras, add databases, in one go and all or nothing. Every refusal is found before
 * anything changes. New databases are made on the service before the rows name them; rows that
 * then fail to write drop them again. The service, version and scope never change, and a default
 * variable keeps its kind and stays until the attachment goes.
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
  if (added.length > 0 && !definition.hasDatabases) {
    throw new ServicesError(
      `${definition.label} has no databases to add`,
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
    ],
  };
};

/*
 * Makes the added databases on the service, holding a lease on the instance (so its idle timer
 * cannot stop it under the statements) and the instance's lock, then the attachment's around the
 * provision itself; returns what drops them again.
 */
const provisionAdded = async (
  ctx: AttachmentCtx,
  loaded: Loaded,
  added: ReadonlyArray<string>,
): Promise<() => Promise<void>> => {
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
      await refuseOnServer(definition, admin, attachment.instanceId, {
        list: added,
        path: 'addDatabases',
        except: attachment.id,
        user: attachment.dbUser,
      });
      const reserved = await reservedOn(attachment.instanceId, attachment.id);
      const all = [...databases.map(({ name }) => name), ...added];
      await ctx.withAttachment(attachment.id, async () => {
        try {
          await definition.provision(admin, {
            user: attachment.dbUser,
            password,
            databases: attachment.scope === 'project' ? all : [],
            reserved,
          });
        } catch (error) {
          throw new ServicesError(
            `${definition.label} refused the new databases, so nothing changed: ${scrub(reasonOf(error))}`,
            'conflict',
            'editFailed',
          );
        }
      });
      const made = attachment.scope === 'project' ? added : [];
      return async () =>
        definition
          .dropDatabases(admin, { user: attachment.dbUser, databases: made, reserved })
          .catch((error: unknown) => {
            console.error(
              `Dropping databases a failed edit added failed: ${scrub(reasonOf(error))}`,
            );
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
      const made = await ServiceDatabase.bulkCreate(
        added.map((name, index) => ({
          attachmentId: id,
          instanceId: attachment.instanceId,
          name,
          position: databases.length + index,
        })),
        { transaction, returning: true },
      );
      const all = [...databases, ...made];
      const dbId = (name: string | undefined): number | null =>
        all.find((row) => row.name === (name ?? all[0]?.name))?.id ?? null;
      const removing = patch.remove ?? [];
      if (removing.length > 0) {
        await ServiceEnvEntry.destroy({ where: { id: removing, attachmentId: id }, transaction });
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

export const updateAttachment = async (
  ctx: AttachmentCtx,
  { userId, id, input }: { userId: number; id: number; input: unknown },
): Promise<void> => {
  const patch = v.parse(AttachmentPatchSchema, input);
  const found = await ownAttachment(userId, id);
  const project = await ownProject(userId, found.projectId);
  await ctx.withProject(found.projectId, async () => {
    const [loaded] = await loadAll({ id, userId });
    if (loaded === undefined) throw new ServicesError('No such service attachment', 'notFound');
    const judged = await judge(ctx, { loaded, project, patch });
    throwRefusals(judged.refusals);
    const added = patch.addDatabases ?? [];
    const undo: () => Promise<void> =
      added.length === 0 ? async () => Promise.resolve() : await provisionAdded(ctx, loaded, added);
    try {
      await writeEdit(ctx, { loaded, project, patch, judged });
    } catch (error) {
      await undo();
      throw error;
    }
  });
};
