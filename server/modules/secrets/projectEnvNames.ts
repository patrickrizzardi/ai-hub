import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import ServiceEnvEntry from '../../database/models/ServiceEnvEntry';

/*
 * One project's variable names are written one writer at a time, typed secrets and service
 * variables alike (modules/services/attachments.ts), so the check that a name is free in the other
 * table and the write that takes it cannot interleave with another's. A transaction-scoped
 * advisory lock: released at commit or rollback.
 */
export const lockProjectEnv = async (
  transaction: Transaction,
  projectId: number,
): Promise<void> => {
  await sequelize.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('project-env:' || :projectId, 0))`,
    {
      replacements: { projectId },
      transaction,
    },
  );
};

// The variable of a service attachment that already has the name, as the sentence a refusal shows.
export const serviceVariableHolding = async (
  transaction: Transaction,
  projectId: number,
  envName: string,
): Promise<string | null> => {
  const entry = await ServiceEnvEntry.findOne({ where: { projectId, envName }, transaction });
  if (entry === null) return null;
  const attachment = await ServiceAttachment.findByPk(entry.attachmentId, { transaction });
  return `${envName} is a variable of this project's ${attachment?.service ?? 'service'} ${attachment?.version ?? ''} attachment. Rename it there, or pick another name.`;
};
