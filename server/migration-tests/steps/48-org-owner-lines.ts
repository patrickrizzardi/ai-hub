import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newSeat, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 48 (orgOwnerLines), over two users' charts, one with a delegate line and a consult
 * line, read through the chart's own view code once every migration is up. High tier also for the
 * key that keeps one user's owner line off another's seat.
 */

const MIGRATION = '48-org-owner-lines';
const fixture = { owner: 0, stranger: 0, chief: 0, lead: 0, peer: 0, peerAgent: 0, theirs: 0 };

const insertOwnerLine = async (
  q: Queries,
  userId: number,
  seatId: number,
): Promise<string | null> =>
  q.refusal(`INSERT INTO "orgOwnerLines" ("userId", "seatId") VALUES ($1, $2)`, [userId, seatId]);

const tableExists = async (q: Queries): Promise<unknown> =>
  (await q.one(`SELECT to_regclass('"orgOwnerLines"') IS NOT NULL AS "exists"`))['exists'];

// The owner's seats and lines as SQL reads them.
const ownersChart = async (q: Queries): Promise<unknown> => ({
  seats: (
    await q.rows(`SELECT "id" FROM "orgSeats" WHERE "userId" = $1 ORDER BY "id"`, [fixture.owner])
  ).map((row) => row['id']),
  lines: (
    await q.rows(
      `SELECT "fromSeatId", "toSeatId", "kind", "backBrief" FROM "orgLines" WHERE "userId" = $1 ORDER BY "id"`,
      [fixture.owner],
    )
  ).map((row) => Object.values(row)),
});

const seededChart = (): { seats: Array<number>; lines: Array<Array<unknown>> } => ({
  seats: [fixture.chief, fixture.lead, fixture.peer],
  lines: [
    [fixture.chief, fixture.lead, 'delegate', true],
    [fixture.lead, fixture.peer, 'consult', false],
  ],
});

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    fixture.stranger = await newUser(db, 'stranger');
    [fixture.chief] = await newSeat(db, fixture.owner, 'Chief');
    [fixture.lead] = await newSeat(db, fixture.owner, 'Lead');
    [fixture.peer, fixture.peerAgent] = await newSeat(db, fixture.owner, 'Peer');
    [fixture.theirs] = await newSeat(db, fixture.stranger, 'Theirs');
    await db.rows(
      `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind", "backBrief")
       VALUES ($1, $2, $3, 'delegate', true), ($1, $3, $4, 'consult', false)`,
      [fixture.owner, fixture.chief, fixture.lead, fixture.peer],
    );
  },

  // Bug caught: the migration touching an existing seat or line; an owner line accepted under one
  // user for another user's seat (the key not carrying userId); or a second owner line to one seat.
  afterUp: async (db) => {
    expect(await ownersChart(db)).toEqual(seededChart());
    await db.probe(async (q) => {
      const { owner, stranger, chief, lead, peer, theirs } = fixture;
      expect(await insertOwnerLine(q, owner, chief)).toBeNull();
      expect(await insertOwnerLine(q, owner, peer)).toBeNull();
      expect(await insertOwnerLine(q, owner, chief)).toBe('orgOwnerLines_seatId_key');
      expect(await insertOwnerLine(q, owner, theirs)).toBe('orgOwnerLines_seat_fkey');
      expect(await insertOwnerLine(q, stranger, lead)).toBe('orgOwnerLines_seat_fkey');
    });
  },

  // Bug caught: the chart view showing the charts differently after the migration, or a seat's or
  // agent's delete leaving its owner line behind.
  atLatest: async (db) => {
    const org = await import('../../modules/org/org');
    const chart = await org.findChart(fixture.owner);
    const shape: unknown = {
      seats: chart.seats.map((seat) => seat.id),
      lines: chart.lines.map((line) => [line.fromSeatId, line.toSeatId, line.kind, line.backBrief]),
    };
    expect(shape).toEqual(seededChart());
    expect(chart.ownerLines).toEqual([]);

    expect(await insertOwnerLine(db, fixture.owner, fixture.chief)).toBeNull();
    expect(await insertOwnerLine(db, fixture.owner, fixture.peer)).toBeNull();
    const ownerLineSeats = async (): Promise<Array<number>> =>
      (await org.findChart(fixture.owner)).ownerLines.map((line) => line.seatId);
    expect(await ownerLineSeats()).toEqual([fixture.chief, fixture.peer]);

    // the peer's agent deleted: its seat goes, and with it its consult line and its owner line
    await db.rows(`DELETE FROM "agents" WHERE "id" = $1`, [fixture.peerAgent]);
    expect(await ownerLineSeats()).toEqual([fixture.chief]);
  },

  // Bug caught: a rollback that drops more than the new table or leaves it, or an up after it that
  // does not start empty over the charts as they stood.
  afterDown: async (db) => {
    expect(await tableExists(db)).toBe(false);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "orgSeats" WHERE "userId" = ANY($1)`, [
        [fixture.owner, fixture.stranger],
      ]),
    ).toBe(3);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "orgLines" WHERE "userId" = $1`, [
        fixture.owner,
      ]),
    ).toBe(1);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(await tableExists(q)).toBe(true);
      expect(await q.count(`SELECT count(*)::int AS "n" FROM "orgOwnerLines"`)).toBe(0);
      const seeded = seededChart();
      expect(await ownersChart(q)).toEqual({
        seats: seeded.seats.slice(0, 2),
        lines: seeded.lines.slice(0, 1),
      });
    });
  },
};

export default step;
