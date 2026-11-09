import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceDatabase from '../../database/models/ServiceDatabase';
import type { ServiceInstanceView } from '../../../shared/validation/Services';
import { publishRowUpdated } from '../library/rowUpdated';
import { ServicesError } from './errors';

/*
 * Who sees and acts on a service instance (docs/services.md, "Who sees an instance"). Instances are
 * shared between accounts: one MySQL container serves every project that attaches its version. An
 * account sees an instance when one of its projects attaches it (a ServiceAttachment of the
 * account's) or when it is the instance of one of the account's projects (serviceInstances
 * projectId, a per-project service's). Nothing else: a shared instance nothing attaches is no
 * account's, and stops on its idle timer.
 *
 * Every read and action a user makes on an instance by id goes through refuseUnseen first, and an
 * id the caller may not see answers exactly as one that does not exist (instanceNotFound), so an id
 * never tells another account's instance from a missing one. A wipe, which deletes the whole volume
 * and with it every database on the instance, is refused (refuseWipe, `instanceShared`) while any
 * attachment on it is another account's; a start and a stop are not, since a stop loses nothing and
 * the next session start brings the instance back.
 *
 * Pushes: a change reaches the clients of each account that sees the instance (publishInstance), in
 * the order the changes were made, with the instance's `failure` (the container's last log lines)
 * scrubbed for that account of every other account's database user and database name (viewFor).
 * The instance's other fields hold nothing of another account.
 */

export const instanceNotFound = (id: number): ServicesError =>
  new ServicesError(`No service instance ${id}`, 'notFound');

// The ids, oldest first, of the instances `userId` sees; of `only`, when given.
export const visibleInstanceIds = async (
  userId: number,
  only: ReadonlyArray<number> | null = null,
): Promise<Array<number>> => {
  if (only?.length === 0) return [];
  const rows = await sequelize.query<{ id: number }>(
    `SELECT i."id"::int AS "id" FROM "serviceInstances" i
      WHERE (i."projectId" IN (SELECT p."id" FROM "projects" p WHERE p."userId" = :userId)
         OR i."id" IN (SELECT a."instanceId" FROM "serviceAttachments" a WHERE a."userId" = :userId))
        ${only === null ? '' : 'AND i."id" IN (:only)'}
      ORDER BY i."id" ASC`,
    {
      type: QueryTypes.SELECT,
      replacements: { userId, ...(only === null ? {} : { only: [...only] }) },
    },
  );
  return rows.map(({ id }) => id);
};

// Throws, as a missing instance would, unless `userId` sees the instance.
export const refuseUnseen = async (userId: number, id: number): Promise<void> => {
  if ((await visibleInstanceIds(userId, [id])).length === 0) throw instanceNotFound(id);
};

/*
 * Throws `instanceShared` while a project of another account attaches the instance: a wipe deletes
 * its volume, and every database on it with it. Called under the instance's lock (instances.ts
 * wipe), so an attach that finished meanwhile is seen; one still under way holds a lease, which the
 * wipe refuses on its own.
 */
export const refuseWipe = async (userId: number, id: number): Promise<void> => {
  const others = await ServiceAttachment.count({
    where: { instanceId: id, userId: { [Op.ne]: userId } },
  });
  if (others === 0) return;
  throw new ServicesError(
    "Another account's project uses this service, so its data cannot be wiped: a wipe deletes every database on the instance, theirs too. Remove your project's attachment instead, which drops only your databases, or wait until no other account's project attaches it.",
    'conflict',
    'instanceShared',
  );
};

// Every account that sees the instance now.
export const viewersOf = async (id: number): Promise<Array<number>> =>
  (
    await sequelize.query<{ userId: number }>(
      `SELECT p."userId"::int AS "userId" FROM "serviceInstances" i
         JOIN "projects" p ON p."id" = i."projectId"
        WHERE i."id" = :id
       UNION
       SELECT a."userId"::int AS "userId" FROM "serviceAttachments" a WHERE a."instanceId" = :id`,
      { type: QueryTypes.SELECT, replacements: { id } },
    )
  ).map(({ userId }) => userId);

const OTHER = '[another account]';

const escaped = (text: string): string => text.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`);

/*
 * The view as `userId` may see it: its failure text with each database name of another account's
 * attachment on the instance (and any name extending one with `_`, a scratch database or a session
 * copy) and each project database user (`hub_p<project>`, with a `_d<database>` suffix or not) of a
 * project that is not the account's replaced by "[another account]".
 */
export const viewFor = async (
  userId: number,
  view: ServiceInstanceView,
): Promise<ServiceInstanceView> => {
  if (view.failure === null) return view;
  const attachments = await ServiceAttachment.findAll({
    where: { instanceId: view.id },
    attributes: ['id', 'userId', 'projectId'],
  });
  const own = new Set(
    attachments.filter((row) => row.userId === userId).map(({ projectId }) => projectId),
  );
  if (view.projectId !== null) own.add(view.projectId);
  const others = attachments.filter((row) => row.userId !== userId).map(({ id }) => id);
  const names =
    others.length === 0
      ? []
      : (
          await ServiceDatabase.findAll({ where: { attachmentId: others }, attributes: ['name'] })
        ).map(({ name }) => name);
  let failure = view.failure.replaceAll(
    /(?<![A-Za-z0-9_])hub_p(\d+)(?:_d\d+)?(?![A-Za-z0-9_])/g,
    (whole, project: string) => (own.has(Number(project)) ? whole : OTHER),
  );
  const sorted = [...new Set(names)].toSorted((a, b) => b.length - a.length);
  if (sorted.length > 0) {
    const named = new RegExp(
      `(?<![A-Za-z0-9_])(?:${sorted.map(escaped).join('|')})(?:_[A-Za-z0-9_]*)?(?![A-Za-z0-9_])`,
      'g',
    );
    failure = failure.replaceAll(named, OTHER);
  }
  return { ...view, failure };
};

// The pushes of each instance, one after another, so a client never gets an older state last.
const queues = new Map<number, Promise<void>>();

const enqueue = (id: number, work: () => Promise<void>): void => {
  const next: Promise<void> = (queues.get(id) ?? Promise.resolve())
    .then(work)
    .catch((error: unknown) => {
      console.error(`Pushing service instance ${id} failed`, error);
    })
    .then(() => {
      if (queues.get(id) === next) queues.delete(id);
    });
  queues.set(id, next);
};

// Pushes the view to every account that sees the instance, as each may see it; never throws.
export const publishInstance = (view: ServiceInstanceView): void => {
  enqueue(view.id, async () => {
    for (const viewer of await viewersOf(view.id)) {
      publishRowUpdated(viewer, {
        type: 'rowUpdated',
        kind: 'serviceInstance',
        row: await viewFor(viewer, view),
      });
    }
  });
};

// Tells these accounts the instance is gone from their view (removed, or no longer theirs).
export const publishInstanceRemoved = (id: number, viewers: ReadonlyArray<number>): void => {
  enqueue(id, async () => {
    for (const viewer of viewers) {
      publishRowUpdated(viewer, {
        type: 'rowUpdated',
        kind: 'serviceInstanceRemoved',
        row: { id },
      });
    }
    return Promise.resolve();
  });
};

// After an account's attachment went: the instance as the others see it now, and gone from that
// account's view when nothing else of its own is on it.
export const publishInstanceLeft = (view: ServiceInstanceView, userId: number): void => {
  publishInstance(view);
  enqueue(view.id, async () => {
    if ((await visibleInstanceIds(userId, [view.id])).length > 0) return;
    publishRowUpdated(userId, {
      type: 'rowUpdated',
      kind: 'serviceInstanceRemoved',
      row: { id: view.id },
    });
  });
};
