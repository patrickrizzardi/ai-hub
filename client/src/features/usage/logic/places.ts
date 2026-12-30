import type { UsagePlace } from '@shared/validation/UsageTabs';

export const placeWhere = (place: UsagePlace): string => {
  const { task, round, chat } = place;
  if (task === null) {
    return chat.title ?? 'Untitled chat';
  }
  return round === null ? task.title : `${task.title}, round ${round}`;
};
