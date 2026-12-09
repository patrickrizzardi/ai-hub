import type { ChecklistItem } from '@shared/validation/SessionChecklist';

export const checklistItem = (id: number, over: Partial<ChecklistItem> = {}): ChecklistItem => ({
  id,
  title: `Card ${id}`,
  status: 'backlog',
  statusChangedAt: '2026-12-09T10:00:00.000Z',
  dependsOn: [],
  assignedAgentName: null,
  blockedBy: null,
  blockedOnName: null,
  line: null,
  ...over,
});
