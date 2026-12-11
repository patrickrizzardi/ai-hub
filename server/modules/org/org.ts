import { ForeignKeyConstraintError, QueryTypes, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import OrgGroup from '../../database/models/OrgGroup';
import OrgLine from '../../database/models/OrgLine';
import OrgOwnerLine from '../../database/models/OrgOwnerLine';
import OrgSeat from '../../database/models/OrgSeat';
import User from '../../database/models/User';
import { lineRefusal } from '../../../shared/utils/orgChart';
import type { Chart, LineCandidate } from '../../../shared/utils/orgChart';
import { orderedShape } from '../../../shared/utils/orgEdits';
import {
  OrgLineInputSchema,
  OrgLinePatchSchema,
  OrgOwnerLineInputSchema,
  OrgSeatInputSchema,
  OrgSeatPatchSchema,
} from '../../../shared/validation/Org';
import type {
  OrgChartView,
  OrgEdit,
  OrgLineKind,
  OrgLineView,
  OrgOwnerLineView,
  OrgSeatAttributes,
  OrgSeatView,
  OrgShape,
} from '../../../shared/validation/Org';
import { LibraryError } from '../library/errors';
import { holdChartLock, withChartLock } from './chartLock';
import {
  assignSeatsToGroup,
  createGroup,
  deleteGroup,
  findGroupIdByName,
  renameGroup,
} from './groups';
import { groupViewsOf, trackProjectChanges } from './groupProjects';
import { lineView, ownerLineView, seatView } from './orgViews';

export { holdChartLock };

/*
 * A user's org chart (shared/validation/Org.ts): every way to read and write it. Every read and
 * write is scoped to the caller; another user's seat, line or agent answers the same 'notFound' as
 * one that does not exist, so a probe learns nothing about which ids exist.
 *
 * A line is checked by the shared checker (shared/utils/orgChart.ts) against the user's chart as it
 * stands. Line writes hold a per-user lock from the read of the chart to the write, so two lines
 * drawn at once (A to B and B to A) cannot both pass the loop and level checks. The database refuses
 * on its own what one row can show (a line to itself, the same line twice, a line to another user's
 * seat), so a write that slips past the checker some other way still fails. A seat may have several
 * leaders: a delegate line onto a seat that already has one adds a leader, and no line is deleted.
 *
 * An owner line (from the owner to a seat) has no checker rule beyond one per seat, which the
 * database refuses on its own; it is written under the same lock so the chart's writes stay in one
 * order. Nothing the hub enforces reads it (shared/validation/Org.ts).
 *
 * Deleting a seat deletes its lines and its owner line (the database cascades); each seat under it
 * loses that leader and keeps any other. Deleting an agent deletes its seat the same way.
 *
 * Groups (shared/validation/Org.ts) and their project links are written in groups.ts and groupProjects.ts; findChart reads
 * them with the chart, chartShape and writeChartEdits carry them for write_org.
 *
 * Every write but a seat's create and PATCH takes the chart lock, and each takes an optional
 * transaction: an approved write_org request (library/changeKinds.ts) replays its edits through
 * these same writes, in order, inside the approval's transaction, which holds the lock from the
 * stale check to the last write (writeChartEdits).
 */

// The transaction option for a query, when one was given.
const inTransaction = (transaction?: Transaction): { transaction?: Transaction } =>
  transaction === undefined ? {} : { transaction };

const seatNotFound = (): LibraryError => new LibraryError('No such seat', 'notFound');
const lineNotFound = (): LibraryError => new LibraryError('No such line', 'notFound');
const agentNotFound = (): LibraryError => new LibraryError('No such agent', 'notFound');
const ownerLineNotFound = (): LibraryError => new LibraryError('No such owner line', 'notFound');

// ownerName is the caller's own name, as stored; '' when the caller has no user row.
export const findChart = async (userId: number): Promise<OrgChartView> => {
  const [seats, lines, ownerLines, groups, owner] = await Promise.all([
    OrgSeat.findAll({ where: { userId }, order: [['id', 'ASC']] }),
    OrgLine.findAll({ where: { userId }, order: [['id', 'ASC']] }),
    OrgOwnerLine.findAll({ where: { userId }, order: [['id', 'ASC']] }),
    OrgGroup.findAll({ where: { userId }, order: [['id', 'ASC']] }),
    User.findByPk(userId, { attributes: ['name'] }),
  ]);
  return {
    seats: seats.map(seatView),
    lines: lines.map(lineView),
    ownerLines: ownerLines.map(ownerLineView),
    groups: await groupViewsOf(userId, groups),
    ownerName: owner?.name ?? '',
  };
};

export const createSeat = async (
  userId: number,
  input: unknown,
  transaction?: Transaction,
): Promise<OrgSeatView> => {
  const { agentId, maxRunning, x, y } = v.parse(OrgSeatInputSchema, input);
  if (
    (await Agent.count({ where: { id: agentId, userId }, ...inTransaction(transaction) })) === 0
  ) {
    throw agentNotFound();
  }
  try {
    return seatView(
      await OrgSeat.create({ userId, agentId, maxRunning, x, y }, inTransaction(transaction)),
    );
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      throw new LibraryError('That agent already has a seat in the chart', 'conflict');
    }
    // the agent was deleted between the check and the write
    if (error instanceof ForeignKeyConstraintError) throw agentNotFound();
    throw error;
  }
};

export const updateSeat = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<OrgSeatView> => {
  // the fields named; a key sent as undefined is no field (JSON has no undefined anyway)
  const patch: Partial<Pick<OrgSeatAttributes, 'maxRunning' | 'x' | 'y'>> = Object.fromEntries(
    Object.entries(v.parse(OrgSeatPatchSchema, input)).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(patch).length === 0) {
    const seat = await OrgSeat.findOne({ where: { id, userId } });
    if (seat === null) throw seatNotFound();
    return seatView(seat);
  }
  const [count, [updated]] = await OrgSeat.update(patch, {
    where: { id, userId },
    returning: true,
  });
  if (count === 0 || updated === undefined) throw seatNotFound();
  return seatView(updated);
};

// Under the chart lock like every line write: the delete cascades into the seat's lines, and a line
// PATCH holds a row lock on the line while it needs a key-share lock on a seat for the line's foreign
// keys. Unlocked, two tabs racing could take those locks in opposite orders and deadlock; locked,
// the delete waits for the write and answers seatNotFound when it ran first. Deleting an agent,
// which cascades to its seat and lines, takes the same lock (modules/library/agents.ts). Answers the
// ids of the agents whose projects changed with it: the seat's agent, when its group gave it any.
export const deleteSeat = async (
  userId: number,
  id: number,
  outer?: Transaction,
): Promise<{ changedAgentIds: Array<number> }> =>
  withChartLock(
    userId,
    async (transaction) => {
      const seat = await OrgSeat.findOne({
        attributes: ['agentId'],
        where: { id, userId },
        transaction,
      });
      if (seat === null) throw seatNotFound();
      // a seat in a group takes the group's projects with it (groupProjects.ts)
      const { changedAgentIds } = await trackProjectChanges(
        userId,
        [seat.agentId],
        transaction,
        async () => {
          if ((await OrgSeat.destroy({ where: { id, userId }, transaction })) === 0) {
            throw seatNotFound();
          }
        },
      );
      return { changedAgentIds };
    },
    outer,
  );

// The user's chart as the checker reads it, each seat named by its agent.
const chartOf = async (userId: number, transaction: Transaction): Promise<Chart> => {
  const [seats, lines] = [
    await sequelize.query<{ id: number; name: string }>(
      `SELECT "s"."id", "a"."name" FROM "orgSeats" AS "s"
       JOIN "agents" AS "a" ON "a"."id" = "s"."agentId"
       WHERE "s"."userId" = :userId`,
      { replacements: { userId }, type: QueryTypes.SELECT, transaction },
    ),
    await OrgLine.findAll({
      attributes: ['id', 'fromSeatId', 'toSeatId', 'kind'],
      where: { userId },
      transaction,
    }),
  ];
  return { seats, lines };
};

// Throws the checker's refusal: an unknown seat as 'notFound', every rule as a 'conflict'.
const assertDrawable = async (
  userId: number,
  line: LineCandidate,
  transaction: Transaction,
  changing?: number,
): Promise<void> => {
  const refusal = lineRefusal(await chartOf(userId, transaction), line, changing);
  if (refusal === null) return;
  throw new LibraryError(
    refusal.message,
    refusal.reason === 'unknownSeat' ? 'notFound' : 'conflict',
  );
};

// A seat gone between the check and the write. Seat and agent deletes wait on the chart lock, so
// this answers a seat that went another way (a user's delete cascading) as a missing one.
const seatGone = (error: unknown): unknown =>
  error instanceof ForeignKeyConstraintError ? seatNotFound() : error;

export const createLine = async (
  userId: number,
  input: unknown,
  outer?: Transaction,
): Promise<OrgLineView> => {
  const line = v.parse(OrgLineInputSchema, input);
  return withChartLock(
    userId,
    async (transaction) => {
      await assertDrawable(userId, line, transaction);
      return lineView(await OrgLine.create({ ...line, userId }, { transaction }));
    },
    outer,
  ).catch((error: unknown) => {
    throw seatGone(error);
  });
};

export const updateLine = async (
  userId: number,
  id: number,
  input: unknown,
  outer?: Transaction,
): Promise<OrgLineView> => {
  const patch = v.parse(OrgLinePatchSchema, input);
  return withChartLock(
    userId,
    async (transaction) => {
      const current = await OrgLine.findOne({ where: { id, userId }, transaction });
      if (current === null) throw lineNotFound();
      const line = v.parse(OrgLineInputSchema, {
        fromSeatId: current.fromSeatId,
        toSeatId: current.toSeatId,
        kind: current.kind,
        backBrief: current.backBrief,
        closingChecklist: current.closingChecklist,
        ...patch,
      });
      // a patch that keeps both ends and the kind (a switch flipped) leaves the chart as it is
      const moves =
        line.fromSeatId !== current.fromSeatId ||
        line.toSeatId !== current.toSeatId ||
        line.kind !== current.kind;
      if (moves) await assertDrawable(userId, line, transaction, id);
      const [, [updated]] = await OrgLine.update(line, {
        where: { id, userId },
        returning: true,
        transaction,
      });
      if (updated === undefined) throw lineNotFound();
      return lineView(updated);
    },
    outer,
  ).catch((error: unknown) => {
    throw seatGone(error);
  });
};

// Under the chart lock like every line write, so a delete never lands between another write's
// read of the chart and its write.
export const deleteLine = async (
  userId: number,
  id: number,
  outer?: Transaction,
): Promise<void> => {
  await withChartLock(
    userId,
    async (transaction) => {
      const removed = await OrgLine.destroy({ where: { id, userId }, transaction });
      if (removed === 0) throw lineNotFound();
    },
    outer,
  );
};

// Another user's seat answers the same 'notFound' as one that does not exist.
export const createOwnerLine = async (
  userId: number,
  input: unknown,
  outer?: Transaction,
): Promise<OrgOwnerLineView> => {
  const { seatId } = v.parse(OrgOwnerLineInputSchema, input);
  return withChartLock(
    userId,
    async (transaction) => {
      if ((await OrgSeat.count({ where: { id: seatId, userId }, transaction })) === 0) {
        throw seatNotFound();
      }
      return ownerLineView(await OrgOwnerLine.create({ userId, seatId }, { transaction }));
    },
    outer,
  ).catch((error: unknown) => {
    if (error instanceof UniqueConstraintError) {
      throw new LibraryError('That seat already reports to you.', 'conflict');
    }
    throw seatGone(error);
  });
};

export const deleteOwnerLine = async (
  userId: number,
  id: number,
  outer?: Transaction,
): Promise<void> => {
  await withChartLock(
    userId,
    async (transaction) => {
      const removed = await OrgOwnerLine.destroy({ where: { id, userId }, transaction });
      if (removed === 0) throw ownerLineNotFound();
    },
    outer,
  );
};

// The user's chart by agent id (Org.ts OrgShape): what a write_org request is checked against and
// judged stale by.
export const chartShape = async (userId: number, transaction?: Transaction): Promise<OrgShape> => {
  const select = {
    replacements: { userId },
    type: QueryTypes.SELECT,
    ...inTransaction(transaction),
  } as const;
  const [seats, lines, owners, groupRows] = [
    await sequelize.query<{ agentId: number }>(
      `SELECT "agentId" FROM "orgSeats" WHERE "userId" = :userId`,
      select,
    ),
    await sequelize.query<{ from: number; to: number; kind: OrgLineKind }>(
      `SELECT "f"."agentId" AS "from", "t"."agentId" AS "to", "l"."kind" FROM "orgLines" AS "l"
       JOIN "orgSeats" AS "f" ON "f"."id" = "l"."fromSeatId"
       JOIN "orgSeats" AS "t" ON "t"."id" = "l"."toSeatId"
       WHERE "l"."userId" = :userId`,
      select,
    ),
    await sequelize.query<{ agentId: number }>(
      `SELECT "s"."agentId" FROM "orgOwnerLines" AS "o" JOIN "orgSeats" AS "s" ON "s"."id" = "o"."seatId"
       WHERE "o"."userId" = :userId`,
      select,
    ),
    await sequelize.query<{ name: string; agentId: number | null }>(
      `SELECT "g"."name", "s"."agentId" FROM "orgGroups" AS "g"
       LEFT JOIN "orgSeats" AS "s" ON "s"."groupId" = "g"."id" AND "s"."userId" = "g"."userId"
       WHERE "g"."userId" = :userId`,
      select,
    ),
  ];
  const groups = new Map<string, Array<number>>();
  for (const { name, agentId } of groupRows) {
    const members = groups.get(name) ?? [];
    if (agentId !== null) members.push(agentId);
    groups.set(name, members);
  }
  return orderedShape({
    seats: seats.map(({ agentId }) => agentId),
    lines,
    ownerLines: owners.map(({ agentId }) => agentId),
    groups: [...groups].map(([name, agentIds]) => ({ name, agentIds })),
  });
};

/*
 * Applies an approved write_org request's edits (shared/utils/orgEdits.ts) through the writes above,
 * in order, in `transaction`, which holds the chart lock. The request was checked against this
 * chart when it was proposed and again by the approval's stale check, so every edit should go
 * through; the writes still make their own checks, and any refusal rolls the whole request back.
 * Answers the ids, ascending, of the agents whose projects an edit changed (a seat removed from or
 * moved between groups, a group removed), for the caller to push once the transaction commits.
 */
export const writeChartEdits = async (
  userId: number,
  edits: ReadonlyArray<OrgEdit>,
  transaction: Transaction,
): Promise<Array<number>> => {
  const changedAgentIds = new Set<number>();
  await holdChartLock(userId, transaction);
  const seatOf = async (agentId: number): Promise<number> => {
    const seat = await OrgSeat.findOne({ where: { userId, agentId }, transaction });
    if (seat === null) throw seatNotFound();
    return seat.id;
  };
  // a line by its ends and kind; a consult line in either direction
  const lineOf = async (from: number, to: number, kind: OrgLineKind): Promise<number> => {
    const [fromSeatId, toSeatId] = [await seatOf(from), await seatOf(to)];
    const line =
      (await OrgLine.findOne({ where: { userId, fromSeatId, toSeatId, kind }, transaction })) ??
      (kind === 'consult'
        ? await OrgLine.findOne({
            where: { userId, fromSeatId: toSeatId, toSeatId: fromSeatId, kind },
            transaction,
          })
        : null);
    if (line === null) throw lineNotFound();
    return line.id;
  };
  const groupOf = async (name: string): Promise<number> => {
    const id = await findGroupIdByName(userId, name, transaction);
    if (id === null) throw new LibraryError(`No such group: "${name}"`, 'notFound');
    return id;
  };
  for (const edit of edits) {
    switch (edit.op) {
      case 'addSeat':
        await createSeat(userId, { agentId: edit.agentId }, transaction);
        break;
      case 'removeSeat':
        (await deleteSeat(userId, await seatOf(edit.agentId), transaction)).changedAgentIds.forEach(
          (id) => changedAgentIds.add(id),
        );
        break;
      case 'addLine':
        await createLine(
          userId,
          { fromSeatId: await seatOf(edit.from), toSeatId: await seatOf(edit.to), kind: edit.kind },
          transaction,
        );
        break;
      case 'removeLine':
        await deleteLine(userId, await lineOf(edit.from, edit.to, edit.kind), transaction);
        break;
      case 'changeLineKind':
        // a back brief is a delegate line's alone, so it goes off with a change to consult
        await updateLine(
          userId,
          await lineOf(edit.from, edit.to, edit.kind),
          { kind: edit.newKind, ...(edit.newKind === 'delegate' ? {} : { backBrief: false }) },
          transaction,
        );
        break;
      case 'addOwnerLine':
        await createOwnerLine(userId, { seatId: await seatOf(edit.agentId) }, transaction);
        break;
      case 'addGroup':
        await createGroup(userId, { name: edit.name }, transaction);
        break;
      case 'renameGroup':
        await renameGroup(userId, await groupOf(edit.name), { name: edit.newName }, transaction);
        break;
      case 'removeGroup':
        (await deleteGroup(userId, await groupOf(edit.name), transaction)).changedAgentIds.forEach(
          (id) => changedAgentIds.add(id),
        );
        break;
      case 'assignSeatsToGroup': {
        const assigned = await assignSeatsToGroup(
          userId,
          {
            seatIds: await Promise.all(edit.agentIds.map(seatOf)),
            groupId: edit.group === null ? null : await groupOf(edit.group),
          },
          transaction,
        );
        assigned.changedAgentIds.forEach((id) => changedAgentIds.add(id));
        break;
      }
      case 'removeOwnerLine':
      default: {
        const seatId = await seatOf(edit.agentId);
        const line = await OrgOwnerLine.findOne({ where: { userId, seatId }, transaction });
        if (line === null) throw ownerLineNotFound();
        await deleteOwnerLine(userId, line.id, transaction);
      }
    }
  }
  return [...changedAgentIds].sort((a, b) => a - b);
};
