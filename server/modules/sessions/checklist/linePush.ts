import Session from '../../../database/models/Session';
import Task from '../../../database/models/Task';
import type { SessionEvent } from '../../../../shared/validation/SessionEvent';
import { hasListener, publishRowUpdated } from '../../library/rowUpdated';
import { viewsOfTasks } from '../../board/views';
import { linesOfTasks } from './line';
import { TODO_WRITE_TOOL } from './todoWrite';

const openTodoWrites = new Map<string, Set<string>>();

const pushLineOf = async (sessionId: string): Promise<void> => {
  const session = await Session.findOne({ attributes: ['userId'], where: { id: sessionId } });
  if (session === null || session.userId === null || !hasListener(session.userId)) return;
  const { userId } = session;
  const tasks = await Task.findAll({
    where: { userId, acceptedSessionId: sessionId, status: 'inProgress' },
  });
  const views = await viewsOfTasks(userId, tasks);
  const lines = await linesOfTasks(userId, views);
  for (const view of views) {
    publishRowUpdated(userId, {
      type: 'rowUpdated',
      kind: 'checklistLine',
      row: { taskId: view.id, line: lines.get(view.id) ?? null },
    });
  }
};

export const noteTodoWriteEvent = (event: SessionEvent): void => {
  if (event.type === 'toolUse' && event.name === TODO_WRITE_TOOL) {
    const open = openTodoWrites.get(event.sessionId) ?? new Set<string>();
    open.add(event.id);
    openTodoWrites.set(event.sessionId, open);
    return;
  }
  if (event.type !== 'toolResult') return;
  const open = openTodoWrites.get(event.sessionId);
  if (open === undefined || !open.delete(event.id)) return;
  if (open.size === 0) openTodoWrites.delete(event.sessionId);
  pushLineOf(event.sessionId).catch((error: unknown) => {
    console.error(`Pushing the checklist line of session ${event.sessionId} failed`, error);
  });
};
