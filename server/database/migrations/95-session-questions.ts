import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * The questions an agent asks the owner in its own session (ask_user_question,
 * shared/validation/SessionQuestion.ts; modules/sessions/ownerQuestions.ts).
 *
 * sessionQuestions: one question. `userId` is the session's owner, held to it by the
 * (sessionId, userId) key of sessions, so a question can never sit in one user's session as
 * another's. `kind` is choice, multi or open; `options` the agent's options, a JSON array of 2 to 4
 * strings for choice and multi and empty for open. `state` is open until it is answered, expires or
 * ends; `answer` ({ picked, text }) is set exactly when it is answered, and `closedAt` exactly when
 * it is not open. A session has at most one open question (the partial unique index), which is
 * what makes an agent ask one at a time.
 *
 * Deleting a session deletes its questions.
 *
 * Only adds: one table and its indexes. The down drops it, and every question with it.
 */
const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "sessionQuestions" (
       "id" UUID PRIMARY KEY,
       "sessionId" UUID NOT NULL,
       "userId" BIGINT NOT NULL,
       "agentName" TEXT NOT NULL,
       "kind" TEXT NOT NULL,
       "text" TEXT NOT NULL,
       "options" JSONB NOT NULL,
       "state" TEXT NOT NULL DEFAULT 'open',
       "answer" JSONB,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       "closedAt" TIMESTAMP WITH TIME ZONE,
       CONSTRAINT "sessionQuestions_session_fkey" FOREIGN KEY ("sessionId", "userId")
         REFERENCES "sessions" ("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "sessionQuestions_kind_check" CHECK ("kind" IN ('choice', 'multi', 'open')),
       CONSTRAINT "sessionQuestions_state_check"
         CHECK ("state" IN ('open', 'answered', 'expired', 'ended')),
       CONSTRAINT "sessionQuestions_text_check" CHECK (char_length("text") BETWEEN 1 AND 2000),
       CONSTRAINT "sessionQuestions_options_check" CHECK (
         jsonb_typeof("options") = 'array' AND (
           ("kind" = 'open' AND jsonb_array_length("options") = 0)
           OR ("kind" <> 'open' AND jsonb_array_length("options") BETWEEN 2 AND 4)
         )
       ),
       CONSTRAINT "sessionQuestions_answer_check"
         CHECK (("state" = 'answered') = ("answer" IS NOT NULL)),
       CONSTRAINT "sessionQuestions_closed_check"
         CHECK (("state" = 'open') = ("closedAt" IS NULL))
     )`,
  );
  // a session's questions, oldest first (GET /sessions/:id/questions)
  await run(
    transaction,
    'CREATE INDEX "sessionQuestions_session" ON "sessionQuestions" ("sessionId", "createdAt", "id")',
  );
  await run(
    transaction,
    `CREATE UNIQUE INDEX "sessionQuestions_one_open" ON "sessionQuestions" ("sessionId")
       WHERE "state" = 'open'`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, 'DROP TABLE "sessionQuestions"');
};
