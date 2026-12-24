import type { TaskView } from '@shared/validation/Board';
import type { LessonView } from '@shared/validation/Lesson';

/*
 * The card fixture the Inbox's tests share. It lives apart from testServer.tsx, which pulls in the
 * whole app, so a test of a pure function does not load it.
 */

export const proposerSession = '55555555-5555-4555-8555-555555555555';

const stamp = (minutesAgo: number): string =>
  new Date(Date.parse('2026-10-30T12:00:00.000Z') - minutesAgo * 60_000).toISOString();

/** A card blocked on the owner: an agent's question with two links, one a repo path and one https. */
export const waitingCard = (over: Partial<TaskView> = {}): TaskView => ({
  id: 6,
  userId: 1,
  projectId: null,
  planId: null,
  title: 'Replace the GPU fan',
  notes: '',
  status: 'blocked',
  statusChangedAt: stamp(1),
  assignedAgentId: 4,
  assignedAgent: { id: 4, name: 'Fan Buyer' },
  // the blocker is not the assignee: the Inbox names the one who asked
  blockedByActor: { kind: 'agent', agentId: 3, name: 'Chief of Staff' },
  acceptedSessionId: proposerSession,
  exitTest: null,
  links: ['quotes/quiet-fan.pdf', 'https://example.com/arctic-p12'],
  claims: null,
  verifyLenses: [],
  failedVerifications: 0,
  verifyFailLimit: 3,
  verifications: [],
  blockedBy: 'patrick',
  blockedReason: 'Order the quiet fan: $34, arriving Thursday.',
  triggerKind: null,
  triggerText: null,
  triggerTaskId: null,
  triggerAt: null,
  triggerPath: null,
  triggerFiredAt: null,
  dependencyFlag: false,
  dependsOn: [],
  version: 4,
  createdAt: stamp(60),
  updatedAt: stamp(1),
  ...over,
});

/** A lesson an agent approved, waiting on the owner: written by agent 1, from plan 4, card 12. */
export const approvedLesson = (over: Partial<LessonView> = {}): LessonView => ({
  id: 21,
  userId: 1,
  class: 'Tests over the 1 s limit get a raised timeout instead of a faster setup',
  cause:
    'The executor reached for a timeout argument because nothing in its brief said the limit is fixed.',
  appliesWhen: 'Any phase that adds or edits a test file in the server suite.',
  changeTargetKind: 'planQuestion',
  changeTarget: 'Ask: is a slow test fixed by less setup?',
  endState: 'The planning question list carries it.',
  cost: 'Two fix rounds on plan P-4.',
  instanceTaskId: 12,
  instanceSessionId: null,
  status: 'approved',
  statusReason: null,
  writtenByAgentId: 1,
  reviewedByKind: 'agent',
  reviewedByAgentId: 3,
  dispatchedSessionId: null,
  dispatchedAt: null,
  appliedByAgentId: null,
  fromPlanId: 4,
  appliedPlanIds: [],
  aarItem: null,
  cardTaskId: null,
  cardProjectId: null,
  toDecide: false,
  reopensTo: null,
  version: 2,
  createdAt: stamp(90),
  updatedAt: stamp(60),
  ...over,
});

/** The card the rules sync files when `.claude/rules/branching.md` cannot be imported (card #519). */
export const ruleSyncTask = (over: Partial<TaskView> = {}): TaskView =>
  waitingCard({
    id: 812,
    projectId: 3,
    title: 'Rule sync cannot import .claude/rules/branching.md',
    blockedByActor: { kind: 'hub', agentId: null, name: null },
    assignedAgent: null,
    assignedAgentId: null,
    acceptedSessionId: null,
    links: [],
    blockedReason:
      'The hub cannot import .claude/rules/branching.md: The description is 301 characters.',
    ...over,
  });

/** The card the rules sync files when a rule file differs in the repository and the hub (conflicts.ts). */
export const conflictTask = (over: Partial<TaskView> = {}): TaskView =>
  waitingCard({
    id: 901,
    projectId: 3,
    title: 'Rule sync conflict: branching',
    blockedByActor: { kind: 'hub', agentId: null, name: null },
    assignedAgent: null,
    assignedAgentId: null,
    acceptedSessionId: null,
    links: [],
    blockedReason:
      'Both the hub and the repository changed .claude/rules/branching.md. Approve writes the hub version to the repository.',
    ...over,
  });
