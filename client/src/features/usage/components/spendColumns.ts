import type { UsageLens } from '@shared/validation/UsageStats';

import type { ColumnMeta } from '../logic/tableColumns';
import { agentTableColumns } from './agentColumns';
import { chatTableColumns, planTableColumns, taskTableColumns } from './lensColumns';

/*
 * The columns each Spend lens offers in its Columns menu, from the same column lists the tables
 * draw (agentColumns.tsx, lensColumns.tsx), so the menu and the table cannot name different
 * columns. What the menu reads (key, header, figure, default) does not depend on the estimate, the
 * buckets or the colours a table's cells are drawn with, so none are passed.
 */

export const spendMenuColumns = (lens: UsageLens): ReadonlyArray<ColumnMeta> => {
  if (lens === 'agents') {
    return agentTableColumns(null, { size: 'day', start: '', count: 0 }, 'UTC');
  }
  if (lens === 'chats') {
    return chatTableColumns(null);
  }
  return lens === 'tasks' ? taskTableColumns(null) : planTableColumns(null, new Map());
};
