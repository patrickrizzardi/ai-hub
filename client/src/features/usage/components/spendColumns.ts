import type { UsageLens } from '@shared/validation/UsageStats';

import type { ColumnMeta } from '../logic/tableColumns';
import { agentTableColumns } from './agentColumns';
import { chatTableColumns, planTableColumns, taskTableColumns } from './lensColumns';

export const spendMenuColumns = (lens: UsageLens): ReadonlyArray<ColumnMeta> => {
  if (lens === 'agents') {
    return agentTableColumns(null, { size: 'day', start: '', count: 0 }, 'UTC');
  }
  if (lens === 'chats') {
    return chatTableColumns(null);
  }
  return lens === 'tasks' ? taskTableColumns(null) : planTableColumns(null, new Map());
};
