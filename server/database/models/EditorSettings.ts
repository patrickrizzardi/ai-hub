import { DataTypes, Model } from 'sequelize';
import { sequelize } from '.';

/*
 * A user's Editor settings (migration 85; modules/editor/settings.ts): the VS Code settings that
 * differ from the hub's defaults, setting name to a boolean, number or string. No row means none.
 */
export interface EditorSettingsAttributes {
  userId: number;
  settings: Record<string, boolean | number | string>;
  updatedAt: Date;
}

export default class EditorSettings
  extends Model<EditorSettingsAttributes, Partial<EditorSettingsAttributes>>
  implements EditorSettingsAttributes
{
  declare readonly userId: number;
  declare readonly settings: Record<string, boolean | number | string>;
  declare readonly updatedAt: Date;
}

EditorSettings.init(
  {
    userId: { type: DataTypes.BIGINT, primaryKey: true },
    settings: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    modelName: 'EditorSettings', // Explicit modelName prevents minification issues in bundled code
    tableName: 'editorSettings',
    timestamps: true,
    createdAt: false,
    sequelize,
  },
);
