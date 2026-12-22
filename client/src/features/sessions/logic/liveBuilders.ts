import type { LiveItem } from './liveItems';
import type { LiveSession } from './live';

export const withItem = (
  s: LiveSession,
  make: (key: string, turn: number) => LiveItem,
): LiveSession => ({
  ...s,
  seq: s.seq + 1,
  items: [...s.items, make(`live-${s.seq}`, s.turn)],
});

interface Notice {
  readonly tone: 'warn' | 'info';
  readonly text: string;
  readonly keep: boolean;
}

export const notice = (s: LiveSession, { tone, text, keep }: Notice, at: number): LiveSession =>
  withItem(s, (key, turn) => ({ kind: 'notice', key, turn, tone, text, keep, at }));
