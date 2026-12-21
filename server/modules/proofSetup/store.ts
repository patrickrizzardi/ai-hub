import { sequelize } from '../../database/models';
import { SETUP_PHASES } from './phases';
import type { SetupPhase } from './phases';

export interface SetupCall {
  sessionId: string;
  phase: SetupPhase;
  toolUseId: string;
  startedAt: Date;
  durationMs: number;
  isError: boolean;
}

const NOT_MEASURED_REASON =
  'No call carrying this phase was recorded for this session since its previous browser drive';

export const recordSetupCall = async (call: SetupCall): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "proofSetupPhases"
       ("sessionId", "phase", "toolUseId", "startedAt", "durationMs", "isError")
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT ("sessionId", "toolUseId") DO NOTHING`,
    {
      bind: [
        call.sessionId,
        call.phase,
        call.toolUseId,
        call.startedAt.toISOString(),
        Math.max(0, Math.round(call.durationMs)),
        call.isError,
      ],
    },
  );
};

export const claimSetupForDrive = async (sessionId: string, driveId: string): Promise<void> => {
  await sequelize.transaction(async (transaction) => {
    await sequelize.query(
      `UPDATE "proofSetupPhases" SET "driveId" = $2
        WHERE "sessionId" = $1 AND "driveId" IS NULL`,
      { bind: [sessionId, driveId], transaction },
    );
    await sequelize.query(
      `INSERT INTO "proofSetupPhases" ("sessionId", "driveId", "phase", "reason")
       SELECT $1::uuid, $2::uuid, p."phase", $4
         FROM unnest($3::text[]) AS p("phase")
        WHERE NOT EXISTS (
          SELECT 1 FROM "proofSetupPhases" m WHERE m."driveId" = $2::uuid AND m."phase" = p."phase")`,
      { bind: [sessionId, driveId, [...SETUP_PHASES], NOT_MEASURED_REASON], transaction },
    );
  });
};

export const discardUnclaimedSetup = async (sessionId: string): Promise<void> => {
  await sequelize.query(
    `DELETE FROM "proofSetupPhases" WHERE "sessionId" = $1 AND "driveId" IS NULL`,
    { bind: [sessionId] },
  );
};
