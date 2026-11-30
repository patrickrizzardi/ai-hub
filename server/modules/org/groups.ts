import { QueryTypes, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import OrgGroup from '../../database/models/OrgGroup';
import OrgSeat from '../../database/models/OrgSeat';
import { OrgGroupAssignSchema, OrgGroupInputSchema } from '../../../shared/validation/Org';
import type { OrgGroupView, OrgSeatView } from '../../../shared/validation/Org';
import { LibraryError } from '../library/errors';
import { withChartLock } from './chartLock';
import { groupView, seatView } from './orgViews';

/*
 * The org chart's groups (shared/validation/Org.ts): a name for a box the Design view draws round
 * seats. Cosmetic only; nothing here changes a seat's lines, tools or what its agent is told.
 *
 * Scoped to the caller like the rest of the chart: another user's group or seat answers 'notFound',
 * as one that does not exist does, naming which one. Every write takes the chart lock and an
 * optional transaction, so an approved write_org request replays its group edits through these
 * same writes inside the approval's transaction (org.ts writeChartEdits). A name is unique per user
 * ignoring case, which the database enforces (migration 131) and a refused write answers as a
 * 'conflict'.
 */

const nameTaken = (name: string): LibraryError =>
  new LibraryError(
    `A group named "${name}" already exists (names are compared ignoring case)`,
    'conflict',
  );

const groupNotFound = (id: number): LibraryError =>
  new LibraryError(`No such group: ${id}`, 'notFound');

export const createGroup = async (
  userId: number,
  input: unknown,
  outer?: Transaction,
): Promise<OrgGroupView> => {
  const { name } = v.parse(OrgGroupInputSchema, input);
  return withChartLock(
    userId,
    async (transaction) => groupView(await OrgGroup.create({ userId, name }, { transaction })),
    outer,
  ).catch((error: unknown) => {
    throw error instanceof UniqueConstraintError ? nameTaken(name) : error;
  });
};

export const renameGroup = async (
  userId: number,
  id: number,
  input: unknown,
  outer?: Transaction,
): Promise<OrgGroupView> => {
  const { name } = v.parse(OrgGroupInputSchema, input);
  return withChartLock(
    userId,
    async (transaction) => {
      const [, [renamed]] = await OrgGroup.update(
        { name },
        { where: { id, userId }, returning: true, transaction },
      );
      if (renamed === undefined) throw groupNotFound(id);
      return groupView(renamed);
    },
    outer,
  ).catch((error: unknown) => {
    throw error instanceof UniqueConstraintError ? nameTaken(name) : error;
  });
};

// The database sets groupId to null on the group's seats (migration 131).
export const deleteGroup = async (
  userId: number,
  id: number,
  outer?: Transaction,
): Promise<void> => {
  await withChartLock(
    userId,
    async (transaction) => {
      if ((await OrgGroup.destroy({ where: { id, userId }, transaction })) === 0) {
        throw groupNotFound(id);
      }
    },
    outer,
  );
};

/**
 * Puts the seats in the group, or in none when groupId is null; a seat in another group moves.
 * All or nothing: every seat and the group must be the user's, else nothing changes and the
 * refusal names the ids. Answers the updated seats by id. O(n) in the seats named.
 */
export const assignSeatsToGroup = async (
  userId: number,
  input: unknown,
  outer?: Transaction,
): Promise<Array<OrgSeatView>> => {
  const { seatIds, groupId } = v.parse(OrgGroupAssignSchema, input);
  return withChartLock(
    userId,
    async (transaction) => {
      const owned = new Set(
        (
          await OrgSeat.findAll({
            attributes: ['id'],
            where: { id: seatIds, userId },
            transaction,
          })
        ).map((seat) => seat.id),
      );
      const missing = seatIds.filter((id) => !owned.has(id));
      if (missing.length > 0) {
        throw new LibraryError(`No such seat: ${missing.join(', ')}`, 'notFound');
      }
      if (
        groupId !== null &&
        (await OrgGroup.count({ where: { id: groupId, userId }, transaction })) === 0
      ) {
        throw groupNotFound(groupId);
      }
      const [, updated] = await OrgSeat.update(
        { groupId },
        { where: { id: seatIds, userId }, returning: true, transaction },
      );
      return updated.map(seatView).sort((a, b) => a.id - b.id);
    },
    outer,
  );
};

// A group by name, ignoring case as the unique index does; null when there is none. For an
// approved write_org request, whose edits name a group (shared/validation/Org.ts OrgEdit).
export const findGroupIdByName = async (
  userId: number,
  name: string,
  transaction: Transaction,
): Promise<number | null> => {
  const [row] = await sequelize.query<{ id: number }>(
    `SELECT "id" FROM "orgGroups" WHERE "userId" = :userId AND lower("name") = lower(:name)`,
    { replacements: { userId, name }, type: QueryTypes.SELECT, transaction },
  );
  return row?.id ?? null;
};
