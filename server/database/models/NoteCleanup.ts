import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { NoteCleanupChange, NoteCleanupStatus } from '../../../shared/validation/NoteCleanup';

// A notes cleanup proposal (migration 99, server/modules/notes/cleanups.ts).
interface NoteCleanupAttributes {
  id: number;
  userId: number;
  agentId: number;
  projectId: number | null;
  sessionId: string;
  status: NoteCleanupStatus;
  summary: string | null;
  changes: Array<NoteCleanupChange>;
  noteVersions: Record<string, number>;
  budgetBefore: number | null;
  budgetAfter: number | null;
  budgetTokens: number | null;
  refusal: string | null;
  proposedAt: Date | null;
  decidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

type NoteCleanupCreationAttributes = Pick<
  NoteCleanupAttributes,
  'userId' | 'agentId' | 'projectId' | 'sessionId' | 'status'
> &
  Partial<NoteCleanupAttributes>;

export default class NoteCleanup
  extends Model<NoteCleanupAttributes, NoteCleanupCreationAttributes>
  implements NoteCleanupAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly agentId: number;
  declare readonly projectId: number | null;
  declare readonly sessionId: string;
  declare readonly status: NoteCleanupStatus;
  declare readonly summary: string | null;
  declare readonly changes: Array<NoteCleanupChange>;
  declare readonly noteVersions: Record<string, number>;
  declare readonly budgetBefore: number | null;
  declare readonly budgetAfter: number | null;
  declare readonly budgetTokens: number | null;
  declare readonly refusal: string | null;
  declare readonly proposedAt: Date | null;
  declare readonly decidedAt: Date | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

NoteCleanup.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    // The composite keys in migration 99 carry userId, so a proposal can only name its own user's
    // agent and project.
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
    },
    agentId: { type: DataTypes.BIGINT, allowNull: false },
    // null: a session with no project
    projectId: { type: DataTypes.BIGINT, allowNull: true },
    sessionId: { type: DataTypes.UUID, allowNull: false },
    status: { type: DataTypes.TEXT, allowNull: false },
    summary: { type: DataTypes.TEXT, allowNull: true },
    changes: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    noteVersions: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    budgetBefore: { type: DataTypes.INTEGER, allowNull: true },
    budgetAfter: { type: DataTypes.INTEGER, allowNull: true },
    budgetTokens: { type: DataTypes.INTEGER, allowNull: true },
    refusal: { type: DataTypes.TEXT, allowNull: true },
    proposedAt: { type: DataTypes.DATE, allowNull: true },
    decidedAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'NoteCleanup', // Explicit modelName prevents minification issues in bundled code
    tableName: 'noteCleanups',
    timestamps: true,
    sequelize,
  },
);
