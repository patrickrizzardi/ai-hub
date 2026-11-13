import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type {
  HubSuggestionKind,
  HubSuggestionStatus,
} from '../../../shared/validation/HubSuggestion';

// One suggestion an agent made about the hub (migration 102; shared/validation/HubSuggestion.ts).
export interface HubSuggestionAttributes {
  id: number;
  userId: number;
  agentId: number | null;
  sessionId: string | null;
  kind: HubSuggestionKind;
  title: string;
  body: string;
  targetTool: string | null;
  status: HubSuggestionStatus;
  statusReason: string | null;
  taskId: number | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

type HubSuggestionCreation = Partial<HubSuggestionAttributes> &
  Pick<HubSuggestionAttributes, 'userId' | 'kind' | 'title' | 'body'>;

export default class HubSuggestion
  extends Model<HubSuggestionAttributes, HubSuggestionCreation>
  implements HubSuggestionAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly agentId: number | null;
  declare readonly sessionId: string | null;
  declare readonly kind: HubSuggestionKind;
  declare readonly title: string;
  declare readonly body: string;
  declare readonly targetTool: string | null;
  declare readonly status: HubSuggestionStatus;
  declare readonly statusReason: string | null;
  declare readonly taskId: number | null;
  declare readonly version: number;
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

HubSuggestion.init(
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    userId: { type: DataTypes.BIGINT, allowNull: false },
    // with userId, composite keys to agents, sessions and tasks, so each is the user's own
    agentId: { type: DataTypes.BIGINT, allowNull: true },
    sessionId: { type: DataTypes.UUID, allowNull: true },
    kind: { type: DataTypes.TEXT, allowNull: false },
    title: { type: DataTypes.TEXT, allowNull: false },
    body: { type: DataTypes.TEXT, allowNull: false },
    targetTool: { type: DataTypes.TEXT, allowNull: true },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'open' },
    statusReason: { type: DataTypes.TEXT, allowNull: true },
    taskId: { type: DataTypes.BIGINT, allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'HubSuggestion', // Explicit modelName prevents minification issues in bundled code
    tableName: 'hubSuggestions',
    timestamps: true,
    sequelize,
  },
);
