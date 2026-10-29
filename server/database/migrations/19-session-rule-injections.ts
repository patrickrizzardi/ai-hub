import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

/*
 * Which glob-triggered rules a session has already been sent (context/globRules.ts): one row per
 * session and rule, written the moment the rule is sent, so a resumed session, which runs in a new
 * process, does not send it again.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'sessionRuleInjections',
    {
      // The composite primary key is the once-per-session guarantee (an insert of a pair already
      // there does nothing) and serves "this session's rows" and the cascade from sessions.
      sessionId: { type: DataTypes.UUID, primaryKey: true },
      ruleId: { type: DataTypes.BIGINT, primaryKey: true },
      userId: { type: DataTypes.BIGINT, allowNull: false },
      createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    },
    { transaction },
  );
  // sessions.id is already unique; this pair is the target of the composite foreign key below, as
  // rules_id_userId_key (migration 3) is for links to rules. A session from before migration 17
  // has no userId, so no row can point at it.
  await queryInterface.addConstraint('sessions', {
    type: 'unique',
    name: 'sessions_id_userId_key',
    fields: ['id', 'userId'],
    transaction,
  });
  // Both keys carry userId, so the session and the rule must belong to the same user: a row
  // recording one user's rule in another user's session is refused by the database itself.
  await sequelize.query(
    `ALTER TABLE "sessionRuleInjections" ADD CONSTRAINT "sessionRuleInjections_session_fkey"
     FOREIGN KEY ("sessionId", "userId") REFERENCES "sessions" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "sessionRuleInjections" ADD CONSTRAINT "sessionRuleInjections_rule_fkey"
     FOREIGN KEY ("ruleId", "userId") REFERENCES "rules" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the cascade delete from rules.
  await queryInterface.addIndex('sessionRuleInjections', ['ruleId'], { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('sessionRuleInjections', { transaction });
  await queryInterface.removeConstraint('sessions', 'sessions_id_userId_key', { transaction });
};
