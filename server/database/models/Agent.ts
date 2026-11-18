/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AgentAttributes, AgentCreationAttributes } from '../../../shared/validation/Agent';
import { withoutRetiredTools } from '../../../shared/validation/Claude';

export default class Agent
  extends Model<AgentAttributes, AgentCreationAttributes>
  implements AgentAttributes
{
  declare readonly id: number;
  declare readonly userId: number;
  declare readonly name: string;
  declare readonly description: string | null;
  declare readonly definition: string;
  declare readonly defaultModel: AgentAttributes['defaultModel'];
  declare readonly defaultEffort: AgentAttributes['defaultEffort'];
  declare readonly tools: Array<string>;
  declare readonly definitionTokens: number | null;
  declare readonly toolsTokens: number | null;
  declare readonly defaultWatch: AgentAttributes['defaultWatch'];
  declare readonly boardScope: AgentAttributes['boardScope'];
  declare readonly verifierLens: string | null;
  declare readonly continuePastContextLimit: AgentAttributes['continuePastContextLimit'];
  declare readonly createdAt: Date;
  declare readonly updatedAt: Date;
}

Agent.init(
  {
    id: {
      type: DataTypes.BIGINT,
      autoIncrement: true,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.BIGINT,
      allowNull: false,
      references: { model: 'users', key: 'id' },
      onDelete: 'CASCADE',
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    // One line for the people picking the agent; never sent to a model (migration 34).
    description: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    definition: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    defaultModel: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    defaultEffort: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    // A list saved before a hub tool was retired may still name it; every read drops it
    // (Claude.ts retiredHubTools), so no launch, count or view sees it.
    tools: {
      type: DataTypes.ARRAY(DataTypes.TEXT),
      allowNull: false,
      defaultValue: [],
      get(): Array<string> {
        // a row selected without its tools column has none to filter
        const tools: unknown = this.getDataValue('tools');
        return Array.isArray(tools) ? withoutRetiredTools(tools as Array<string>) : [];
      },
    },
    // Null until measured; the database nulls them when the text changes (migration 16).
    definitionTokens: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    toolsTokens: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    // The task board (migration 52); the owner sets both.
    defaultWatch: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'task',
    },
    boardScope: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'reach',
    },
    // what makes the agent a verifier (migration 82); the owner sets it
    verifierLens: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    // whether dispatch_agent may continue a session past the context limit (migration 114); the
    // owner sets it
    continuePastContextLimit: {
      type: DataTypes.TEXT,
      allowNull: false,
      defaultValue: 'allowed',
    },
    createdAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
    updatedAt: {
      allowNull: false,
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    modelName: 'Agent', // Explicit modelName prevents minification issues in bundled code
    tableName: 'agents',
    timestamps: true,
    sequelize,
  },
);
