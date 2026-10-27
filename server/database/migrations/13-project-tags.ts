import { DataTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

const queryInterface = sequelize.getQueryInterface();

export const up = async (transaction: Transaction): Promise<void> => {
  await queryInterface.createTable(
    'projectTags',
    {
      // The composite primary key makes each link unique and serves "a project's tags".
      projectId: { type: DataTypes.BIGINT, primaryKey: true },
      tagId: { type: DataTypes.BIGINT, primaryKey: true },
      userId: { type: DataTypes.BIGINT, allowNull: false },
    },
    { transaction },
  );
  // Composite foreign keys are raw SQL: Sequelize's addConstraint types only take one referenced
  // column. Both carry userId, so the project and the tag must belong to the same user: a
  // link across users is rejected by the database itself.
  await sequelize.query(
    `ALTER TABLE "projectTags" ADD CONSTRAINT "projectTags_project_fkey"
     FOREIGN KEY ("projectId", "userId") REFERENCES "projects" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "projectTags" ADD CONSTRAINT "projectTags_tag_fkey"
     FOREIGN KEY ("tagId", "userId") REFERENCES "tags" ("id", "userId")
     ON DELETE CASCADE ON UPDATE CASCADE`,
    { transaction },
  );
  // Serves the reverse lookup ("projects with this tag") and the cascade delete from tags.
  await queryInterface.addIndex('projectTags', ['tagId'], { transaction });
};

export const down = async (transaction: Transaction): Promise<void> => {
  await queryInterface.dropTable('projectTags', { transaction });
};
