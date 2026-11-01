import { ForeignKeyConstraintError, Op, QueryTypes, UniqueConstraintError } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import OrgLine from '../../database/models/OrgLine';
import OrgOwnerLine from '../../database/models/OrgOwnerLine';
import OrgSeat from '../../database/models/OrgSeat';
import User from '../../database/models/User';
import { lineRefusal } from '../../../shared/utils/orgChart';
import type { Chart, LineCandidate } from '../../../shared/utils/orgChart';
import {
  OrgLineInputSchema,
  OrgLinePatchSchema,
  OrgOwnerLineInputSchema,
  OrgSeatInputSchema,
  OrgSeatPatchSchema,
} from '../../../shared/validation/Org';
import type {
  OrgChartView,
  OrgLineView,
  OrgOwnerLineView,
  OrgSeatAttributes,
  OrgSeatView,
} from '../../../shared/validation/Org';
import { LibraryError } from '../library/errors';

/*
 * A user's org chart (shared/validation/Org.ts): every way to read and write it. Every read and
 * write is scoped to the caller; another user's seat, line or agent answers the same 'notFound' as
 * one that does not exist, so a probe learns nothing about which ids exist.
 *
 * A line is checked by the shared checker (shared/utils/orgChart.ts) against the user's chart as it
 * stands. Line writes hold a per-user lock from the read of the chart to the write, so two lines
 * drawn at once (A to B and B to A) cannot both pass the loop check. The database refuses on its own
 * what one row can show (a line to itself, a second parent, the same line twice), so a write that
 * slips past the checker some other way still fails. A seat has one delegator at most, and the
 * database still refuses a second; a delegate line onto a seat that has one is not refused but
 * replaces it: in the same transaction the old line is deleted, then the new one is written, so the
 * unique index is never violated and a failure leaves the old line where it was. The replaced line
 * is gone for good; the new line starts from the defaults, not the old line's settings.
 *
 * An owner line (from the owner to a seat) has no checker rule beyond one per seat, which the
 * database refuses on its own; it is written under the same lock so the chart's writes stay in one
 * order. Nothing the hub enforces reads it (shared/validation/Org.ts).
 *
 * Deleting a seat deletes its lines and its owner line (the database cascades); the seats under it
 * then have no delegate line in, and no agent above them. Deleting an agent deletes its seat the
 * same way.
 */

const LOCK_NAMESPACE = 3501; // any constant; the two-key form keeps it apart from the migration lock

const seatNotFound = (): LibraryError => new LibraryError('No such seat', 'notFound');
const lineNotFound = (): LibraryError => new LibraryError('No such line', 'notFound');
const agentNotFound = (): LibraryError => new LibraryError('No such agent', 'notFound');
const ownerLineNotFound = (): LibraryError => new LibraryError('No such owner line', 'notFound');

const seatView = (seat: OrgSeat): OrgSeatView => ({
  id: seat.id,
  agentId: seat.agentId,
  maxRunning: seat.maxRunning,
  x: seat.x,
  y: seat.y,
  createdAt: seat.createdAt.toISOString(),
  updatedAt: seat.updatedAt.toISOString(),
});

const lineView = (line: OrgLine): OrgLineView => ({
  id: line.id,
  fromSeatId: line.fromSeatId,
  toSeatId: line.toSeatId,
  kind: line.kind,
  backBrief: line.backBrief,
  closingChecklist: line.closingChecklist,
  createdAt: line.createdAt.toISOString(),
  updatedAt: line.updatedAt.toISOString(),
});

const ownerLineView = (line: OrgOwnerLine): OrgOwnerLineView => ({
  id: line.id,
  seatId: line.seatId,
  createdAt: line.createdAt.toISOString(),
  updatedAt: line.updatedAt.toISOString(),
});

// ownerName is the caller's own name, as stored; '' when the caller has no user row.
export const findChart = async (userId: number): Promise<OrgChartView> => {
  const [seats, lines, ownerLines, owner] = await Promise.all([
    OrgSeat.findAll({ where: { userId }, order: [['id', 'ASC']] }),
    OrgLine.findAll({ where: { userId }, order: [['id', 'ASC']] }),
    OrgOwnerLine.findAll({ where: { userId }, order: [['id', 'ASC']] }),
    User.findByPk(userId, { attributes: ['name'] }),
  ]);
  return {
    seats: seats.map(seatView),
    lines: lines.map(lineView),
    ownerLines: ownerLines.map(ownerLineView),
    ownerName: owner?.name ?? '',
  };
};

export const createSeat = async (userId: number, input: unknown): Promise<OrgSeatView> => {
  const { agentId, maxRunning, x, y } = v.parse(OrgSeatInputSchema, input);
  if ((await Agent.count({ where: { id: agentId, userId } })) === 0) throw agentNotFound();
  try {
    return seatView(await OrgSeat.create({ userId, agentId, maxRunning, x, y }));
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
// replace holds a row lock on the old line while it needs a key-share lock on the seat for the new
// line's foreign key. Unlocked, two tabs racing could take those locks in opposite orders and
// deadlock; locked, the delete waits for the replace and answers seatNotFound when it ran first.
// Deleting an AGENT cascades to its seat and lines without this lock (modules/library/agents.ts), so
// that one race with a replace can still deadlock into a 500; parked.md has it.
export const deleteSeat = async (userId: number, id: number): Promise<void> => {
  await withChartLock(userId, async (transaction) => {
    const removed = await OrgSeat.destroy({ where: { id, userId }, transaction });
    if (removed === 0) throw seatNotFound();
  });
};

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

// Runs `work` holding the user's chart lock until its transaction ends.
const withChartLock = async <T>(
  userId: number,
  work: (transaction: Transaction) => Promise<T>,
): Promise<T> =>
  sequelize.transaction(async (transaction) => {
    await sequelize.query('SELECT pg_advisory_xact_lock(:namespace, :userId)', {
      replacements: { namespace: LOCK_NAMESPACE, userId },
      transaction,
    });
    return work(transaction);
  });

// Throws the checker's refusal: an unknown seat as 'notFound', every rule as a 'conflict'.
const assertDrawable = async (
  userId: number,
  line: LineCandidate,
  transaction: Transaction,
  replacing?: number,
): Promise<void> => {
  const refusal = lineRefusal(await chartOf(userId, transaction), line, replacing);
  if (refusal === null) return;
  throw new LibraryError(
    refusal.message,
    refusal.reason === 'unknownSeat' ? 'notFound' : 'conflict',
  );
};

// Deletes the delegate line into the target of `line`, if `line` is a delegate line and the seat
// has one other than `keeping` (a line being changed is not its own old delegator). Called after
// the checker passed and before the write, inside the chart lock's transaction.
const dropOldDelegator = async (
  userId: number,
  line: LineCandidate,
  transaction: Transaction,
  keeping?: number,
): Promise<void> => {
  if (line.kind !== 'delegate') return;
  await OrgLine.destroy({
    where: {
      userId,
      toSeatId: line.toSeatId,
      kind: 'delegate',
      ...(keeping === undefined ? {} : { id: { [Op.ne]: keeping } }),
    },
    transaction,
  });
};

// A seat gone between the check and the write. Seat deletes wait on the chart lock, so only a seat
// that its agent's deletion cascaded away (agent deletes do not take the chart lock) gets here.
const seatGone = (error: unknown): unknown =>
  error instanceof ForeignKeyConstraintError ? seatNotFound() : error;

export const createLine = async (userId: number, input: unknown): Promise<OrgLineView> => {
  const line = v.parse(OrgLineInputSchema, input);
  return withChartLock(userId, async (transaction) => {
    await assertDrawable(userId, line, transaction);
    await dropOldDelegator(userId, line, transaction);
    return lineView(await OrgLine.create({ ...line, userId }, { transaction }));
  }).catch((error: unknown) => {
    throw seatGone(error);
  });
};

export const updateLine = async (
  userId: number,
  id: number,
  input: unknown,
): Promise<OrgLineView> => {
  const patch = v.parse(OrgLinePatchSchema, input);
  return withChartLock(userId, async (transaction) => {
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
    await assertDrawable(userId, line, transaction, id);
    // a patch that moves neither the target nor the kind onto delegate (a back brief or checklist
    // toggle, a new source) cannot give the target a second delegator, so there is nothing to drop
    const retargets =
      line.toSeatId !== current.toSeatId ||
      (line.kind === 'delegate' && current.kind !== 'delegate');
    if (retargets) await dropOldDelegator(userId, line, transaction, id);
    const [, [updated]] = await OrgLine.update(line, {
      where: { id, userId },
      returning: true,
      transaction,
    });
    if (updated === undefined) throw lineNotFound();
    return lineView(updated);
  }).catch((error: unknown) => {
    throw seatGone(error);
  });
};

export const deleteLine = async (userId: number, id: number): Promise<void> => {
  const removed = await OrgLine.destroy({ where: { id, userId } });
  if (removed === 0) throw lineNotFound();
};

// Another user's seat answers the same 'notFound' as one that does not exist.
export const createOwnerLine = async (
  userId: number,
  input: unknown,
): Promise<OrgOwnerLineView> => {
  const { seatId } = v.parse(OrgOwnerLineInputSchema, input);
  return withChartLock(userId, async (transaction) => {
    if ((await OrgSeat.count({ where: { id: seatId, userId }, transaction })) === 0) {
      throw seatNotFound();
    }
    return ownerLineView(await OrgOwnerLine.create({ userId, seatId }, { transaction }));
  }).catch((error: unknown) => {
    if (error instanceof UniqueConstraintError) {
      throw new LibraryError('That seat already reports to you.', 'conflict');
    }
    throw seatGone(error);
  });
};

export const deleteOwnerLine = async (userId: number, id: number): Promise<void> => {
  const removed = await OrgOwnerLine.destroy({ where: { id, userId } });
  if (removed === 0) throw ownerLineNotFound();
};
