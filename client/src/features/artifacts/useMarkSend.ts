import { useEffect, useRef, useState } from 'react';

import type { ChangeCounts } from './logic/marks';

const SENT_SHOWN_MS = 4_000;

export interface SentNote {
  readonly counts: ChangeCounts;
  readonly at: Date;
  readonly queued: boolean;
}

export interface MarkSend {
  readonly sending: boolean;
  readonly failure: string | null;
  readonly sent: SentNote | null;
  readonly start: (counts: ChangeCounts, queued: boolean) => void;
}

const total = (counts: ChangeCounts): number => counts.new + counts.changed + counts.deleted;

export const useMarkSend = (waiting: ChangeCounts, problem: string | null): MarkSend => {
  const [pending, setPending] = useState<SentNote | null>(null);
  const [sent, setSent] = useState<SentNote | null>(null);
  const timer = useRef(0);
  const left = total(waiting);
  useEffect(() => {
    if (pending === null) return;
    if (problem !== null) {
      setPending(null);
    } else if (left === 0) {
      setSent(pending);
      setPending(null);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setSent(null), SENT_SHOWN_MS);
    }
  }, [pending, problem, left]);
  useEffect(() => (): void => window.clearTimeout(timer.current), []);
  return {
    sending: pending !== null,
    failure: pending === null ? problem : null,
    sent,
    start: (counts, queued) => {
      setSent(null);
      setPending({ counts, at: new Date(), queued });
    },
  };
};
