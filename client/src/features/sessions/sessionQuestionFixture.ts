import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

import { rootId } from './testServer';

const stamp = '2026-10-30T12:00:00.000Z';

/** A question an agent asked, as the hub stores it, open unless `over` says otherwise. */
export const sessionQuestion = (
  id: string,
  over: Partial<SessionQuestionView> = {},
): SessionQuestionView => ({
  id,
  sessionId: rootId,
  agentName: 'planner',
  kind: 'choice',
  text: 'Where should the job queue for verifier runs live?',
  options: ['Postgres, a jobs table claimed with SKIP LOCKED', 'Redis streams'],
  state: 'open',
  answer: null,
  createdAt: stamp,
  closedAt: null,
  ...over,
});
