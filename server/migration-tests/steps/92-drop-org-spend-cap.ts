import { expect } from 'bun:test';
import { newUser } from '../seeds';
import type { Step } from '../step';

/*
 * Migration 92 (drops the org-wide spend cap 91 added to orgSettings; a cap is a strategic plan's
 * S2 answer now), over an org settings row from before it. High tier (migration; data integrity):
 * the row must survive with its verifier list, and the down must bring the columns back as 91 made
 * them, an old row reading as no cap and a cap above 0 still refused without its currency. The
 * live rows hold only 91's default (0, no currency or period), so no stored cap is lost; the step
 * declares the dropped columns and checks by name.
 */

const fixture = { owner: 0 };

const CAP_COLUMNS = ['spendCapCents', 'spendCapCurrency', 'spendCapPeriod'];

const step: Step = {
  declares: {
    columns: {
      'orgSettings.spendCapCents':
        "a spend cap is a strategic plan's S2 answer, not an org setting",
      'orgSettings.spendCapCurrency': 'goes with orgSettings.spendCapCents',
      'orgSettings.spendCapPeriod': 'goes with orgSettings.spendCapCents',
    },
    constraints: {
      'orgSettings.orgSettings_spendCap_check': 'goes with the cap columns it checked',
      'orgSettings.orgSettings_spendCapCurrency_check': 'goes with the cap columns it checked',
      'orgSettings.orgSettings_spendCapPeriod_check': 'goes with the cap columns it checked',
      'orgSettings.orgSettings_spendCap_complete': 'goes with the cap columns it checked',
    },
  },

  seed: async (db) => {
    fixture.owner = await newUser(db, 'owner');
    await db.rows(
      `INSERT INTO "orgSettings" ("userId", "verifierAgentIds") VALUES ($1, ARRAY[7]::bigint[])`,
      [fixture.owner],
    );
  },

  // Bug caught: a cap column or check left behind, or the org row lost with them.
  afterUp: async (db) => {
    expect(
      await db.count(
        `SELECT count(*)::int AS "n" FROM information_schema.columns
          WHERE table_name = 'orgSettings' AND column_name = ANY($1)`,
        [CAP_COLUMNS],
      ),
    ).toBe(0);
    expect(
      await db.rows(
        `SELECT "verifierAgentIds"::int[] AS "ids" FROM "orgSettings" WHERE "userId" = $1`,
        [fixture.owner],
      ),
    ).toEqual([{ ids: [7] }]);
  },

  // Bug caught: a rollback that brings the columns back with a default that reads as a cap the
  // owner never set, or without the check that a cap above 0 names its currency.
  afterDown: async (db) => {
    expect(
      await db.rows(
        `SELECT "spendCapCents"::int AS "cents", "spendCapCurrency", "spendCapPeriod"
           FROM "orgSettings" WHERE "userId" = $1`,
        [fixture.owner],
      ),
    ).toEqual([{ cents: 0, spendCapCurrency: null, spendCapPeriod: null }]);
    await db.probe(async (q) => {
      expect(
        await q.refusal(`UPDATE "orgSettings" SET "spendCapCents" = 100 WHERE "userId" = $1`, [
          fixture.owner,
        ]),
      ).toBe('orgSettings_spendCap_complete');
    });
  },
};

export default step;
