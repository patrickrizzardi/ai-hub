import { Op } from 'sequelize';
import Task from '../../../database/models/Task';
import type { TaskView } from '../../../../shared/validation/Board';
import type {
  ChecklistItem,
  ChecklistLine,
  SessionChecklist,
} from '../../../../shared/validation/SessionChecklist';
import { viewsOfTasks } from '../../board/views';
import { ownedSession } from '../sessions';
import { cardIdsHandedDown } from './cards';
import { linesOfTasks } from './line';

export const itemOfTask = (task: TaskView, line: ChecklistLine | null): ChecklistItem => ({
  id: task.id,
  title: task.title,
  status: task.status,
  statusChangedAt: task.statusChangedAt,
  dependsOn: task.dependsOn,
  assignedAgentName: task.assignedAgent === null ? null : task.assignedAgent.name,
  blockedBy: task.blockedBy,
  line,
});

export const findChecklist = async (
  userId: number,
  sessionId: string,
): Promise<SessionChecklist> => {
  const session = await ownedSession(userId, sessionId);
  const ids = await cardIdsHandedDown(userId, session.id);
  if (ids.length === 0) return { items: [] };
  const tasks = await Task.findAll({
    where: { userId, id: { [Op.in]: ids } },
    order: [['id', 'ASC']],
  });
  const views = await viewsOfTasks(userId, tasks);
  const lines = await linesOfTasks(userId, views);
  return { items: views.map((view) => itemOfTask(view, lines.get(view.id) ?? null)) };
};
