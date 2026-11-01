import { expect } from 'bun:test';
import type { Queries } from '../db';
import { newSeat, newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 46 (orgLines.closingChecklist), over a chart with a delegate line (back brief on) and a
 * consult line, read through the chart's own view code once every migration is up.
 */

const MIGRATION = '46-org-line-closing-checklist';
const fixture = { owner: 0, chief: 0, lead: 0, peer: 0 };

// A line row as every insert wrote it before this migration: no closingChecklist named.
const insertLine = async (
  q: Queries,
  [from, to, kind, backBrief]: [from: number, to: number, kind: string, backBrief: boolean],
): Promise<void> => {
  await q.rows(
    `INSERT INTO "orgLines" ("userId", "fromSeatId", "toSeatId", "kind", "backBrief")
     VALUES ($1, $2, $3, $4, $5)`,
    [fixture.owner, from, to, kind, backBrief],
  );
};

const checklistColumn = async (q: Queries): Promise<Array<unknown>> =>
  q.rows(
    `SELECT "is_nullable", "column_default" FROM "information_schema"."columns"
     WHERE "table_name" = 'orgLines' AND "column_name" = 'closingChecklist'`,
  );

const step: Step = {
  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    [fixture.chief] = await newSeat(db, fixture.owner, 'Chief');
    [fixture.lead] = await newSeat(db, fixture.owner, 'Lead');
    [fixture.peer] = await newSeat(db, fixture.owner, 'Peer');
    await insertLine(db, [fixture.chief, fixture.lead, 'delegate', true]);
    await insertLine(db, [fixture.lead, fixture.peer, 'consult', false]);
  },

  // Bug caught: a column that is nullable or defaults to false, so a line from before it (or one
  // written by an insert that names no switch) stops asking its dispatched agent for the closing
  // checklist it was asked for until now.
  afterUp: async (db) => {
    expect(await checklistColumn(db)).toEqual([{ is_nullable: 'NO', column_default: 'true' }]);
  },

  // Bug caught: a stored switch the chart view does not show, or the migration touching a line's
  // other fields.
  atLatest: async (db) => {
    const org = await import('../../modules/org/org');
    await insertLine(db, [fixture.peer, fixture.chief, 'consult', false]);
    await db.rows(
      `UPDATE "orgLines" SET "closingChecklist" = false WHERE "fromSeatId" = $1 AND "toSeatId" = $2`,
      [fixture.peer, fixture.chief],
    );
    const switches = (await org.findChart(fixture.owner)).lines.map((line) => [
      line.kind,
      line.backBrief,
      line.closingChecklist,
    ]);
    expect(switches).toEqual([
      ['delegate', true, true],
      ['consult', false, true],
      ['consult', false, false],
    ]);
  },

  // Bug caught: a rollback that leaves the column or loses a line, or an up after it that brings a
  // switched-off checklist back as off.
  afterDown: async (db) => {
    expect(await checklistColumn(db)).toEqual([]);
    expect(
      await db.count(`SELECT count(*)::int AS "n" FROM "orgLines" WHERE "userId" = $1`, [
        fixture.owner,
      ]),
    ).toBe(3);
    await db.probe(async (q) => {
      await q.migrate(MIGRATION, 'up');
      expect(
        (
          await q.rows(
            `SELECT "kind", "backBrief", "closingChecklist" FROM "orgLines" WHERE "userId" = $1 ORDER BY "id"`,
            [fixture.owner],
          )
        ).map((row) => Object.values(row)),
      ).toEqual([
        ['delegate', true, true],
        ['consult', false, true],
        ['consult', false, true],
      ]);
    });
  },
};

export default step;
