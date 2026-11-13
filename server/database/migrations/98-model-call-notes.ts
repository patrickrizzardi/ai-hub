import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The relevance pick now covers an agent's RELEVANCE notes as well as its rules (card #236), and
 * its usage row records both. Adds three columns to modelCalls beside the rule ones (migration 21):
 * noteCount (the notes the picker was shown), pickedNoteIds and injectedNoteIds, as ruleCount,
 * pickedRuleIds and injectedRuleIds are. Existing rows get 0 and empty lists, which is what they
 * are: no call before this one was shown a note. Only columns are added; no row is rewritten.
 *
 * The ids are plain bigint arrays, not keys: a note can be deleted later and the usage row must
 * keep what was picked, as the rule ids are kept.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "modelCalls"
       ADD COLUMN "noteCount" INTEGER NOT NULL DEFAULT 0 CHECK ("noteCount" >= 0),
       ADD COLUMN "pickedNoteIds" BIGINT[] NOT NULL DEFAULT '{}',
       ADD COLUMN "injectedNoteIds" BIGINT[] NOT NULL DEFAULT '{}'`,
    { transaction },
  );
};

// Drops the three columns, and with them the note ids they held; the rule columns stay.
export const down = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "modelCalls" DROP COLUMN "injectedNoteIds", DROP COLUMN "pickedNoteIds",
       DROP COLUMN "noteCount"`,
    { transaction },
  );
};
