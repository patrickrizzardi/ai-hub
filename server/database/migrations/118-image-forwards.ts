import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * A third kind of session image: `forward`, an image an agent passed to another session with the
 * forward_image tool (modules/sessions/hubForward.ts). It is a row of its own in the receiving
 * session, with its own copy of the bytes, so the receiver's chat shows it under the hub message
 * that carries it and deleting the sender's session leaves it.
 *
 * Three columns say where it came from, all null for an owner's or an agent's own image:
 *  - forwardedFromImageId: the row that was forwarded; ON DELETE SET NULL, so deleting the
 *    original (its session going) keeps the copy.
 *  - forwardedBySessionId: the sender's session id as text, with no key, so the tag survives the
 *    sender's deletion.
 *  - forwardedByAgentName: the sender's agent name when it forwarded, for the same reason.
 * sessionImages_forward_check ties them: a `forward` row has the sender's session id and agent
 * name, any other source has none of the three. A forward has no `path` (it was not saved by the
 * receiver), so the source check gains that third case.
 *
 * The sweep of images no message took (images/store.ts sweepAbandoned) now covers a forward whose
 * message never got handed over (the hub went down between the copy and the send), so the partial
 * index that serves it names both kinds.
 *
 * Rows that exist keep their values: none is a forward, so the new columns are null and both
 * checks hold. The down deletes every `forward` row (it cannot stay under a check that has no such
 * source), then drops the checks and columns and puts migration 88's source check back.
 */
const SOURCE_CHECK_BEFORE = `("source" = 'user' AND "path" IS NULL) OR ("source" = 'agent' AND "path" IS NOT NULL)`;
const SOURCE_CHECK_AFTER = `${SOURCE_CHECK_BEFORE} OR ("source" = 'forward' AND "path" IS NULL)`;

export const up = async (transaction: Transaction): Promise<void> => {
  const run = async (sql: string): Promise<unknown> => sequelize.query(sql, { transaction });
  await run(`ALTER TABLE "sessionImages" DROP CONSTRAINT "sessionImages_source_check"`);
  await run(
    `ALTER TABLE "sessionImages" ADD CONSTRAINT "sessionImages_source_check" CHECK (${SOURCE_CHECK_AFTER})`,
  );
  await run(`ALTER TABLE "sessionImages"
    ADD COLUMN "forwardedFromImageId" UUID,
    ADD COLUMN "forwardedBySessionId" TEXT,
    ADD COLUMN "forwardedByAgentName" TEXT`);
  await run(`ALTER TABLE "sessionImages" ADD CONSTRAINT "sessionImages_forwardedFrom_fkey"
    FOREIGN KEY ("forwardedFromImageId") REFERENCES "sessionImages" ("id")
    ON DELETE SET NULL ON UPDATE CASCADE`);
  await run(`ALTER TABLE "sessionImages" ADD CONSTRAINT "sessionImages_forward_check" CHECK (
    ("source" = 'forward' AND "forwardedBySessionId" IS NOT NULL AND "forwardedByAgentName" IS NOT NULL)
    OR ("source" <> 'forward' AND "forwardedFromImageId" IS NULL AND "forwardedBySessionId" IS NULL
        AND "forwardedByAgentName" IS NULL)
  )`);
  // serves the SET NULL when an original is deleted
  await run(
    `CREATE INDEX "sessionImages_forwardedFrom" ON "sessionImages" ("forwardedFromImageId")
       WHERE "forwardedFromImageId" IS NOT NULL`,
  );
  await run(`DROP INDEX "sessionImages_unsent"`);
  await run(
    `CREATE INDEX "sessionImages_unsent" ON "sessionImages" ("createdAt")
       WHERE "source" IN ('user', 'forward') AND "messageId" IS NULL`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  const run = async (sql: string): Promise<unknown> => sequelize.query(sql, { transaction });
  await run(`DELETE FROM "sessionImages" WHERE "source" = 'forward'`);
  await run(`DROP INDEX "sessionImages_unsent"`);
  await run(
    `CREATE INDEX "sessionImages_unsent" ON "sessionImages" ("createdAt")
       WHERE "source" = 'user' AND "messageId" IS NULL`,
  );
  await run(`ALTER TABLE "sessionImages" DROP CONSTRAINT "sessionImages_source_check"`);
  await run(
    `ALTER TABLE "sessionImages" ADD CONSTRAINT "sessionImages_source_check" CHECK (${SOURCE_CHECK_BEFORE})`,
  );
  // the key and the index go with the column
  await run(`ALTER TABLE "sessionImages" DROP CONSTRAINT "sessionImages_forward_check"`);
  await run(`ALTER TABLE "sessionImages"
    DROP COLUMN "forwardedFromImageId",
    DROP COLUMN "forwardedBySessionId",
    DROP COLUMN "forwardedByAgentName"`);
};
