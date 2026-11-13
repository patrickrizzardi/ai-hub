import type { UsagePlace } from '@shared/validation/UsageTabs';

/** Where a run or a request happened, as a side panel's list names it: the card and its round, else the chat. */
export const placeWhere = (place: UsagePlace): string => {
  const { task, round, chat } = place;
  if (task === null) {
    return chat.title ?? 'Untitled chat';
  }
  return round === null ? task.title : `${task.title}, round ${round}`;
};
