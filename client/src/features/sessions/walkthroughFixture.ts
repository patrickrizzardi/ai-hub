import type { Step, WalkthroughView } from '@shared/validation/Walkthrough';

import { rootId } from './testServer';

const stamp = '2026-10-30T12:00:00.000Z';

export const walkthroughId = 'eeeeeeee-eeee-4eee-8eee-000000000001';

const walkthroughStep = (key: string, title: string, over: Partial<Step> = {}): Step => ({
  key,
  title,
  body: `Do ${title.toLowerCase()} and tell ${'planner'} when it is finished.`,
  nextOpen: false,
  question: null,
  state: 'ahead',
  postedAt: stamp,
  resolvedAt: null,
  stuckAt: null,
  stuckText: null,
  answer: null,
  added: null,
  edited: null,
  removed: null,
  ...over,
});

export const liveWalkthrough = (over: Partial<WalkthroughView> = {}): WalkthroughView => ({
  id: walkthroughId,
  sessionId: rootId,
  sessionIds: [rootId],
  liveSessionId: rootId,
  agentName: 'planner',
  title: 'Set up the tunnel',
  state: 'live',
  endReason: null,
  waiting: false,
  steps: [
    walkthroughStep('1', 'Install the client', { state: 'current' }),
    walkthroughStep('2', 'Sign in'),
    walkthroughStep('3', 'Open the tunnel'),
  ],
  presses: [],
  createdAt: stamp,
  endedAt: null,
  ...over,
});
