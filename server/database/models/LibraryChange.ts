import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { Optional } from '../../../shared/utils/Optional';
import type {
  LibraryChangeAttributes,
  LibraryChangeFields,
  LibraryChangeKind,
  LibraryChangeOperation,
  LibraryChangeStatus,
} from '../../../shared/validation/LibraryChange';
import { readableChangeFields } from '../../../shared/validation/LibraryChange';

// A library change an agent proposed, waiting for or holding the owner's decision (migration 50;
// shared/validation/LibraryChange.ts).
export default class LibraryChange
  extends Model<
    LibraryChangeAttributes,
    Optional<
      LibraryChangeAttributes,
      | 'id'
      | 'changedFields'
      | 'status'
      | 'decisionNote'
      | 'applyError'
      | 'createdAt'
      | 'decidedAt'
      | 'replacedById'
      | 'inChat'
      | 'clash'
      | 'openedAt'
      | 'held'
    >
  >
  implements LibraryChangeAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly proposerSessionId: string | null;
  declare readonly proposerAgentId: number | null;
  declare readonly kind: LibraryChangeKind;
  declare readonly operation: LibraryChangeOperation;
  declare readonly targetId: number | null;
  declare readonly base: LibraryChangeFields | null;
  declare readonly proposed: LibraryChangeFields;
  declare readonly changedFields: Array<string>;
  declare readonly reason: string;
  declare readonly status: LibraryChangeStatus;
  declare readonly decisionNote: string | null;
  declare readonly applyError: string | null;
  declare readonly createdAt: Date;
  declare readonly decidedAt: Date | null;
  declare readonly replacedById: number | null;
  declare readonly inChat: boolean;
  declare readonly clash: LibraryChangeAttributes['clash'];
  declare readonly openedAt: Date | null;
  declare readonly held: boolean;
}

LibraryChange.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // with userId, composite keys to sessions and agents, so they are the user's own
    proposerSessionId: { type: DataTypes.UUID, allowNull: true },
    proposerAgentId: { type: DataTypes.BIGINT, allowNull: true },
    kind: { type: DataTypes.TEXT, allowNull: false },
    operation: { type: DataTypes.TEXT, allowNull: false },
    targetId: { type: DataTypes.BIGINT, allowNull: true },
    // Read without the hub tools retired since the change was made (Claude.ts retiredHubTools).
    base: {
      type: DataTypes.JSONB,
      allowNull: true,
      get(): LibraryChangeFields | null {
        return readableChangeFields(this.getDataValue('base'));
      },
    },
    proposed: {
      type: DataTypes.JSONB,
      allowNull: false,
      get(): LibraryChangeFields {
        return readableChangeFields(this.getDataValue('proposed'));
      },
    },
    changedFields: { type: DataTypes.ARRAY(DataTypes.TEXT), allowNull: false, defaultValue: [] },
    reason: { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'pending' },
    decisionNote: { type: DataTypes.TEXT, allowNull: true },
    applyError: { type: DataTypes.TEXT, allowNull: true },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    decidedAt: { type: DataTypes.DATE, allowNull: true },
    // the request that replaced this one, the same user's (with userId, a key to libraryChanges)
    replacedById: { type: DataTypes.BIGINT, allowNull: true },
    // waits only in the asking session's chat (migration 106)
    inChat: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // set when an approval found the item changed under the card beyond a merge (migration 143)
    clash: { type: DataTypes.JSONB, allowNull: true },
    openedAt: { type: DataTypes.DATE, allowNull: true },
    held: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  {
    modelName: 'LibraryChange', // Explicit modelName prevents minification issues in bundled code
    tableName: 'libraryChanges',
    timestamps: true,
    updatedAt: false,
    sequelize,
  },
);
