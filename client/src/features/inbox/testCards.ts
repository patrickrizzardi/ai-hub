import type { TaskView } from '@shared/validation/Board';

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
