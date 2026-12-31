import { useState } from 'react';

import { useAfterDelay } from '@/lib/useAfterDelay';

import type { ApiError } from '../library/api/http';
import { NO_ANSWER_STATUS } from '../library/api/http';
import { useBulkRetireSessions } from './api/bulkRetire';
import type { BulkNotice } from './logic/bulkRetire';
import { noticeAfterRetire } from './logic/bulkRetire';

export type BulkPhase = 'idle' | 'retiring' | 'undoing';

export interface BulkRetireFlow {
  readonly selecting: boolean;
  readonly ticked: ReadonlySet<string>;
  readonly notice: BulkNotice | null;
  readonly phase: BulkPhase;
  readonly slow: boolean;
  readonly start: () => void;
  readonly stop: () => void;
  readonly toggle: (id: string) => void;
  readonly tick: (ids: ReadonlyArray<string>) => void;
  readonly clear: () => void;
  readonly retire: (ids: ReadonlyArray<string>) => void;
  readonly undo: () => void;
  readonly dismiss: () => void;
}

const slowAfterMilliseconds = 1000;

const failureMessage = (error: ApiError): string | null =>
  error.status === NO_ANSWER_STATUS ? null : error.message;

export const useBulkRetireFlow = (): BulkRetireFlow => {
  const bulk = useBulkRetireSessions();
  const [selecting, setSelecting] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<BulkNotice | null>(null);
  const [phase, setPhase] = useState<BulkPhase>('idle');
  const slow = useAfterDelay(phase === 'retiring', slowAfterMilliseconds);

  const withoutFailedNotice = (held: BulkNotice | null): BulkNotice | null =>
    held?.kind === 'notRetired' ? null : held;

  const stop = (): void => {
    setSelecting(false);
    setTicked(new Set());
    setNotice(withoutFailedNotice);
  };

  const retire = (ids: ReadonlyArray<string>): void => {
    if (phase !== 'idle' || ids.length === 0) {
      return;
    }
    setPhase('retiring');
    setNotice(null);
    bulk.mutate(
      { ids, retired: true },
      {
        onSuccess: (result) => {
          const next = noticeAfterRetire(ids, result);
          if (next.kind === 'partial') {
            setTicked(new Set(next.refused.map((refusal) => refusal.sessionId)));
          } else {
            setSelecting(false);
            setTicked(new Set());
          }
          setNotice(next);
          setPhase('idle');
        },
        onError: (error) => {
          setNotice({ kind: 'notRetired', count: ids.length, message: failureMessage(error) });
          setPhase('idle');
        },
      },
    );
  };

  const undo = (): void => {
    if (
      phase !== 'idle' ||
      (notice?.kind !== 'retired' && notice?.kind !== 'partial' && notice?.kind !== 'undoFailed')
    ) {
      return;
    }
    const { undoIds, count } = notice;
    setPhase('undoing');
    bulk.mutate(
      { ids: undoIds, retired: false },
      {
        onSuccess: () => {
          if (notice.kind === 'partial') {
            setSelecting(false);
            setTicked(new Set());
          }
          setNotice({ kind: 'broughtBack', count });
          setPhase('idle');
        },
        onError: (error) => {
          setNotice({ kind: 'undoFailed', count, undoIds, message: failureMessage(error) });
          setPhase('idle');
        },
      },
    );
  };

  return {
    selecting,
    ticked,
    notice,
    phase,
    slow,
    start: () => {
      setSelecting(true);
      setTicked(new Set());
      setNotice(withoutFailedNotice);
    },
    stop,
    toggle: (id) => {
      if (phase !== 'idle') {
        return;
      }
      setTicked((held) => {
        const next = new Set(held);
        if (!next.delete(id)) {
          next.add(id);
        }
        return next;
      });
    },
    tick: (ids) => setTicked((held) => new Set([...held, ...ids])),
    clear: () => setTicked(new Set()),
    retire,
    undo,
    dismiss: () => setNotice(null),
  };
};
