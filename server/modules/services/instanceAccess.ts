import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import type { ServiceInstanceView } from '../../../shared/validation/Services';
import { publishRowUpdated } from '../library/rowUpdated';
import { ServicesError } from './errors';

/*
 * Who sees and acts on a service instance (docs/services.md, "Who sees an instance"). Every
 * instance is one project's (serviceInstances.projectId): one container per project, service and
 * version. An account sees an instance when it owns that project, and nothing else.
 *
 * Every read and action a user makes on an instance by id goes through refuseUnseen first, and an
 * id the caller may not see answers exactly as one that does not exist (instanceNotFound), so an id
 * never tells another account's instance from a missing one.
 *
 * Pushes: a change reaches the clients of the account that owns the instance's project
 * (publishInstance), in the order the changes were made.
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
    `SELECT i."id"::int AS "id"
       FROM "serviceInstances" i JOIN "projects" p ON p."id" = i."projectId"
      WHERE p."userId" = :userId ${only === null ? '' : 'AND i."id" IN (:only)'}
      ORDER BY 1 ASC`,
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

// The account that owns the instance's project, or null when the instance or its project is gone.
export const ownerOf = async (id: number): Promise<number | null> => {
  const [row] = await sequelize.query<{ userId: number }>(
    `SELECT p."userId"::int AS "userId"
       FROM "serviceInstances" i JOIN "projects" p ON p."id" = i."projectId"
      WHERE i."id" = :id`,
    { type: QueryTypes.SELECT, replacements: { id } },
  );
  return row?.userId ?? null;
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

// Pushes the view to the account that owns the instance's project; never throws.
export const publishInstance = (view: ServiceInstanceView): void => {
  enqueue(view.id, async () => {
    const owner = await ownerOf(view.id);
    if (owner === null) return;
    publishRowUpdated(owner, { type: 'rowUpdated', kind: 'serviceInstance', row: view });
  });
};

// Tells the account that owned the instance it is gone (removed with its attachment or project).
export const publishInstanceRemoved = (id: number, owner: number | null): void => {
  enqueue(id, async () => {
    if (owner !== null) {
      publishRowUpdated(owner, {
        type: 'rowUpdated',
        kind: 'serviceInstanceRemoved',
        row: { id },
      });
    }
    return Promise.resolve();
  });
};
