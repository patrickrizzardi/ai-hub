import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  WorktreeKind,
  WorktreeRemovalReason,
  WorktreeStatus,
} from '../../../shared/validation/Worktree';

/*
 * One git worktree the hub made for a session (migration 71), or for the owner (kind 'owner',
 * migration 86: never with a session). Only modules/worktrees writes it.
 * What a client sees is shared/validation/Worktree.ts WorktreeView; removalReason and pushedSha are
 * the hub's own bookkeeping: the final status a removal under way ends in, so a removal cut short by
 * a crash is finished the same way (worktrees/lifecycle.ts removeWorktree), and the last commit the hub pushed for the
 * branch, which tells whether its work is all on GitHub.
 */
export interface WorktreeAttributes {
  id: number;
  userId: number;
  projectId: number;
  sessionId: string | null;
  // an agent's session's, or the owner's own (no session, ever)
  kind: WorktreeKind;
  branch: string;
  baseBranch: string;
  path: string;
  status: WorktreeStatus;
  attention: string | null;
  removalReason: WorktreeRemovalReason | null;
  prNumber: number | null;
  pushedSha: string | null;
  reviewPull: number | null;
  // the commit the worktree started from (its base's, or the reused branch's, tip on GitHub)
  startSha: string | null;
  createdAt: Date;
  updatedAt: Date;
  mergedAt: Date | null;
  removedAt: Date | null;
}

export type WorktreeCreationAttributes = Pick<
  WorktreeAttributes,
  'userId' | 'projectId' | 'sessionId' | 'branch' | 'baseBranch' | 'path' | 'startSha'
> &
  Partial<Pick<WorktreeAttributes, 'kind' | 'reviewPull'>>;

export default class Worktree
  extends Model<WorktreeAttributes, WorktreeCreationAttributes>
  implements WorktreeAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly projectId: number;
  declare readonly sessionId: string | null;
  declare readonly kind: WorktreeKind;
  declare readonly branch: string;
  declare readonly baseBranch: string;
  declare readonly path: string;
  declare readonly status: WorktreeStatus;
  declare readonly attention: string | null;
  declare readonly removalReason: WorktreeRemovalReason | null;
  declare readonly prNumber: number | null;
  declare readonly pushedSha: string | null;
  declare readonly reviewPull: number | null;
  declare readonly startSha: string | null;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
  declare readonly mergedAt: Date | null;
  declare readonly removedAt: Date | null;
}

Worktree.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // with userId, composite foreign keys to projects and sessions, so both are the user's
    projectId: { type: DataTypes.BIGINT, allowNull: false },
    sessionId: { type: DataTypes.UUID, allowNull: true },
    kind: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'agent' },
    branch: { type: DataTypes.TEXT, allowNull: false },
    baseBranch: { type: DataTypes.TEXT, allowNull: false },
    path: { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'active' },
    attention: { type: DataTypes.TEXT, allowNull: true },
    removalReason: { type: DataTypes.TEXT, allowNull: true },
    prNumber: { type: DataTypes.INTEGER, allowNull: true },
    pushedSha: { type: DataTypes.TEXT, allowNull: true },
    reviewPull: { type: DataTypes.INTEGER, allowNull: true },
    startSha: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    mergedAt: { type: DataTypes.DATE, allowNull: true },
    removedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    modelName: 'Worktree', // Explicit modelName prevents minification issues in bundled code
    tableName: 'worktrees',
    timestamps: true,
    sequelize,
  },
);
