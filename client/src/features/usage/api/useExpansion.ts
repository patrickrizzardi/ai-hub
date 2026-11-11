import type {
  ChatUsageRow,
  PlanUsageRow,
  TaskUsageRow,
  UsageRangeName,
} from '@shared/validation/UsageStats';

import { inBackground } from '@/lib/background';

import type { ExpansionSection } from '../logic/expansion';
import { chatSections, planSections, taskSections } from '../logic/expansion';
import { readFailure, useChatUsage, usePlanUsage, useTaskUsage } from './queries';

/** The row an expansion belongs to, with the lens it is a row of. */
export type ExpandableRow =
  | { readonly lens: 'chats'; readonly row: ChatUsageRow }
  | { readonly lens: 'tasks'; readonly row: TaskUsageRow }
  | { readonly lens: 'plans'; readonly row: PlanUsageRow };

export type Expansion =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed'; readonly message: string; readonly retry: () => void }
  | { readonly phase: 'ready'; readonly sections: Array<ExpansionSection> };

/**
 * What an open row shows: its detail while it loads, why it could not be read (with the retry that
 * reads it again), or its lines. The row mounts this only while open.
 */
export const useExpansion = (
  open: ExpandableRow,
  range: UsageRangeName,
  timeZone: string,
): Expansion => {
  const { key } = open.row;
  const chat = useChatUsage(key, range, timeZone, open.lens === 'chats');
  const task = useTaskUsage(key, range, timeZone, open.lens === 'tasks');
  const plan = usePlanUsage(key, range, timeZone, open.lens === 'plans');
  const answer = { chats: chat, tasks: task, plans: plan }[open.lens];
  if (answer.error !== null) {
    return {
      phase: 'failed',
      message: readFailure(answer.error),
      retry: () => {
        inBackground(answer.refetch());
      },
    };
  }
  if (open.lens === 'chats' && chat.data !== undefined) {
    return { phase: 'ready', sections: chatSections(chat.data) };
  }
  if (open.lens === 'tasks' && task.data !== undefined) {
    return { phase: 'ready', sections: taskSections(task.data, open.row.rounds) };
  }
  if (open.lens === 'plans' && plan.data !== undefined) {
    return { phase: 'ready', sections: planSections(plan.data) };
  }
  return { phase: 'loading' };
};
