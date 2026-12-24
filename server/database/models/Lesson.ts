import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AarItemKind } from '../../../shared/validation/Aar';
import type {
  ChangeTargetKind,
  LessonReviewerKind,
  LessonStatus,
  RejectedFromStatus,
} from '../../../shared/validation/Lesson';

// One lesson from an after action review (migrations 62, 90, 144 and 2026_12_24_045338; shared/validation/Lesson.ts).
export interface LessonAttributes {
  id: number;
  userId: number;
  class: string;
  cause: string;
  appliesWhen: string;
  changeTargetKind: ChangeTargetKind;
  changeTarget: string;
  endState: string;
  cost: string | null;
  instanceTaskId: number | null;
  instanceSessionId: string | null;
  status: LessonStatus;
  statusReason: string | null;
  writtenByAgentId: number | null;
  reviewedByKind: LessonReviewerKind | null;
  reviewedByAgentId: number | null;
  dispatchedSessionId: string | null;
  dispatchedAt: Date | null;
  appliedByAgentId: number | null;
  aarItemKind: AarItemKind | null;
  aarItemNumber: number | null;
  cardTaskId: number | null;
  rejectedFromStatus: RejectedFromStatus | null;
  rejectedFromReason: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

type LessonCreation = Partial<LessonAttributes> &
  Pick<
    LessonAttributes,
    'userId' | 'class' | 'cause' | 'appliesWhen' | 'changeTargetKind' | 'changeTarget' | 'endState'
  >;

export default class Lesson
  extends Model<LessonAttributes, LessonCreation>
  implements LessonAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly class: string;
  declare readonly cause: string;
  declare readonly appliesWhen: string;
  declare readonly changeTargetKind: ChangeTargetKind;
  declare readonly changeTarget: string;
  declare readonly endState: string;
  declare readonly cost: string | null;
  declare readonly instanceTaskId: number | null;
  declare readonly instanceSessionId: string | null;
  declare readonly status: LessonStatus;
  declare readonly statusReason: string | null;
  declare readonly writtenByAgentId: number | null;
  declare readonly reviewedByKind: LessonReviewerKind | null;
  declare readonly reviewedByAgentId: number | null;
  declare readonly dispatchedSessionId: string | null;
  declare readonly dispatchedAt: Date | null;
  declare readonly appliedByAgentId: number | null;
  declare readonly aarItemKind: AarItemKind | null;
  declare readonly aarItemNumber: number | null;
  declare readonly cardTaskId: number | null;
  declare readonly rejectedFromStatus: RejectedFromStatus | null;
  declare readonly rejectedFromReason: string | null;
  declare readonly version: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Lesson.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    class: { type: DataTypes.TEXT, allowNull: false },
    cause: { type: DataTypes.TEXT, allowNull: false },
    appliesWhen: { type: DataTypes.TEXT, allowNull: false },
    changeTargetKind: { type: DataTypes.TEXT, allowNull: false },
    changeTarget: { type: DataTypes.TEXT, allowNull: false },
    endState: { type: DataTypes.TEXT, allowNull: false },
    cost: { type: DataTypes.TEXT, allowNull: true },
    // with userId, composite keys to tasks, sessions and agents, so each is the user's own
    instanceTaskId: { type: DataTypes.BIGINT, allowNull: true },
    instanceSessionId: { type: DataTypes.UUID, allowNull: true },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'pending' },
    statusReason: { type: DataTypes.TEXT, allowNull: true },
    writtenByAgentId: { type: DataTypes.BIGINT, allowNull: true },
    reviewedByKind: { type: DataTypes.TEXT, allowNull: true },
    reviewedByAgentId: { type: DataTypes.BIGINT, allowNull: true },
    // where the owner sent it (migration 90); the session's delete nulls the id and keeps the time
    dispatchedSessionId: { type: DataTypes.UUID, allowNull: true },
    dispatchedAt: { type: DataTypes.DATE, allowNull: true },
    // the agent that marked it applied (migration 144); null when the owner did, and once it is deleted
    appliedByAgentId: { type: DataTypes.BIGINT, allowNull: true },
    // the review item it answers (migration 2026_12_24_045338): both set or both null
    aarItemKind: { type: DataTypes.TEXT, allowNull: true },
    aarItemNumber: { type: DataTypes.INTEGER, allowNull: true },
    // the card the owner made from it; the card's delete nulls it
    cardTaskId: { type: DataTypes.BIGINT, allowNull: true },
    // what a reject archived it out of, so a reopen restores it; only on an archived lesson
    rejectedFromStatus: { type: DataTypes.TEXT, allowNull: true },
    rejectedFromReason: { type: DataTypes.TEXT, allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'Lesson', // Explicit modelName prevents minification issues in bundled code
    tableName: 'lessons',
    timestamps: true,
    sequelize,
  },
);
