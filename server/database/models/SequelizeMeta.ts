/* eslint-disable max-lines */

import { DataTypes, Model } from 'sequelize';
import type { Optional } from 'sequelize';
import { sequelize } from '.';

export interface SequelizeMetaAttributes {
  table: string;
}

export type SequelizeMetaCreationAttributes = Optional<SequelizeMetaAttributes, 'table'>;

export default class SequelizeMeta
  extends Model<SequelizeMetaAttributes, SequelizeMetaCreationAttributes>
  implements SequelizeMetaAttributes
{
  declare readonly table: string;
}

SequelizeMeta.init(
  {
    table: {
      type: DataTypes.STRING,
      unique: true,
    },
  },
  {
    modelName: 'SequelizeMeta', // Explicit modelName prevents minification issues in bundled code
    tableName: 'sequelizeMeta',
    timestamps: false,
    sequelize,
  },
);

// The table has no id column; without this Sequelize adds one and selects it.
SequelizeMeta.removeAttribute('id');
