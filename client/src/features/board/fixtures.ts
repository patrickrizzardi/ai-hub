import type { BoardPlanView, TaskTodoView, TaskView } from '@shared/validation/Board';

/* Cards, steps and plans as the hub sends them, for the board's tests. */

const stamp = '2026-11-01T20:00:00.000Z';

export const makeTask = (id: number, over: Partial<TaskView> = {}): TaskView => ({
  id,
  userId: 1,
  projectId: 1,
  planId: null,
  title: `Card ${id}`,
  notes: '',
  status: 'backlog',
  statusChangedAt: stamp,
  assignedAgentId: null,
  assignedAgent: null,
  blockedByActor: null,
  acceptedSessionId: null,
  exitTest: null,
  links: [],
  claims: null,
  verifyLenses: [],
  failedVerifications: 0,
  verifyFailLimit: 3,
  verifications: [],
  blockedBy: null,
  blockedReason: null,
  triggerKind: null,
  triggerText: null,
  triggerTaskId: null,
  triggerAt: null,
  triggerPath: null,
  triggerFiredAt: null,
  dependencyFlag: false,
  dependsOn: [],
  version: 1,
  createdAt: stamp,
  updatedAt: stamp,
  ...over,
});

export const makeTodo = (
  id: number,
  taskId: number,
  over: Partial<TaskTodoView> = {},
): TaskTodoView => ({
  id,
  taskId,
  userId: 1,
  text: `Step ${id}`,
  done: false,
  position: id,
  createdAt: stamp,
  updatedAt: stamp,
  ...over,
});

export const makePlan = (id: number, over: Partial<BoardPlanView> = {}): BoardPlanView => ({
  id,
  userId: 1,
  projectId: 1,
  title: `Plan ${id}`,
  intent: null,
  rollup: { state: 'doing', cards: 0, cardsDone: 0 },
  status: 'inProgress',
  level: null,
  style: null,
  rigor: 'standard',
  parentPlanId: null,
  lineKey: null,
  supersedesPlanId: null,
  approval: null,
  approvalTaskId: null,
  version: 1,
  createdAt: stamp,
  updatedAt: stamp,
  ...over,
});
