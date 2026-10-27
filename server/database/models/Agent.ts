/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';
import type { AgentAttributes, AgentCreationAttributes } from '../../../shared/types/Agent';

export default class Agent
  extends Model<AgentAttributes, AgentCreationAttributes>
  implements AgentAttributes
{
  declare readonly id: number;
  declare readonly name: string;
  declare readonly definition: string;
  declare readonly defaultModel: AgentAttributes['defaultModel'];
  declare readonly defaultEffort: AgentAttributes['defaultEffort'];
  declare readonly rules: number[];
  declare readonly runbooks: number[];
  declare readonly projects: number[];
  declare readonly tools: string[];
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
    name: {
      type: DataTypes.STRING,
      allowNull: false,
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
    rules: {
      type: DataTypes.NUMBER,
      allowNull: true,
    },
    runbooks: {
      type: DataTypes.NUMBER,
      allowNull: true,
    },
    projects: {
      type: DataTypes.NUMBER,
      allowNull: true,
    },
    tools: {
      type: DataTypes.STRING,
      allowNull: true,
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
