import { formatElapsed } from '@/lib/duration';

import type { SessionView } from '../api/types';
import { agentStatus } from '../logic/present';

export type StatusTone = 'run' | 'need' | 'fail' | 'idle';

export const statusLineOf = (
  session: SessionView,
  live: boolean,
  now: number,
): { readonly tone: StatusTone; readonly text: string } => {
  if (session.askingOwner) {
    return { tone: 'need', text: 'Needs you' };
  }
  if (session.pause === 'paused') {
    return {
      tone: 'need',
      text: session.hold?.stopped === true ? 'Stopped by you' : 'Paused by you',
    };
  }
  if (session.pause === 'pausing') {
    return { tone: 'need', text: 'Pausing…' };
  }
  if (live) {
    const started = session.lastRunAt === null ? null : Date.parse(session.lastRunAt);
    return {
      tone: 'run',
      text: started === null ? 'Working' : `Working · ${formatElapsed(Math.max(0, now - started))}`,
    };
  }
  if (session.retired) {
    return { tone: 'idle', text: 'Retired' };
  }
  return agentStatus(session) === 'failed'
    ? { tone: 'fail', text: 'Last run failed' }
    : { tone: 'idle', text: 'Idle' };
};
