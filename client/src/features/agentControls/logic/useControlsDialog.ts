import { useState } from 'react';

import type { ControlsPreview, ControlsScope } from '@shared/validation/AgentControls';
import { useNow } from '@/lib/clock';

import { useControlsWatch } from '../api/agentControls';
import type { TrackedRow } from './dialogModel';
import { canLetFinish, trackRows } from './dialogModel';

type DialogVerb = 'stop' | 'kill';

export interface ControlsDialogData {
  readonly status: 'loading' | 'error' | 'ready';
  readonly errorMessage: string | null;
  readonly preview: ControlsPreview | null;
  /** Stop: the agents that ran while the dialog was open, finished ones kept. Kill: every agent that has something to lose. */
  readonly rows: ReadonlyArray<TrackedRow>;
  readonly ticked: ReadonlySet<string>;
  readonly onTick: (sessionId: string, on: boolean) => void;
  readonly onTickAll: (on: boolean) => void;
  readonly now: number;
  /** Local clock minus the server's, from the last preview. */
  readonly skew: number;
}

interface Tracked {
  readonly source: ControlsPreview | null;
  readonly rows: ReadonlyArray<TrackedRow>;
}

const rowsOfPreview = (
  preview: ControlsPreview | null,
  previous: ReadonlyArray<TrackedRow>,
  verb: DialogVerb,
): Array<TrackedRow> => {
  if (preview === null) return [];
  if (verb === 'stop') return trackRows(previous, preview.sessions);
  return preview.sessions.map((session) => ({ session, finished: false }));
};

const statusOf = (
  preview: ControlsPreview | null,
  error: Error | null,
): ControlsDialogData['status'] => {
  if (preview !== null) return 'ready';
  return error === null ? 'loading' : 'error';
};

/**
 * The Stop or Kill dialog's live data: the preview followed over the socket, its rows (Stop keeps an
 * agent whose turn ended, dimmed), the "Let this finish" ticks and a one-second clock. A tick on an
 * agent that no longer has a call to let through is dropped when the rows change.
 */
export const useControlsDialog = (scope: ControlsScope, verb: DialogVerb): ControlsDialogData => {
  const { watched, query } = useControlsWatch(scope);
  const now = useNow();
  const [tracked, setTracked] = useState<Tracked>({ source: null, rows: [] });
  const [tickedIds, setTickedIds] = useState<ReadonlySet<string>>(new Set());
  const preview = watched?.preview ?? null;
  // derived from the preview during render, so no frame shows rows older than the data
  if (preview !== tracked.source) {
    setTracked({
      source: preview,
      rows: rowsOfPreview(preview, tracked.rows, verb),
    });
  }
  const rows = preview === tracked.source ? tracked.rows : [];
  const letable = new Set(rows.filter(canLetFinish).map((row) => row.session.sessionId));
  const ticked = new Set([...tickedIds].filter((id) => letable.has(id)));
  return {
    status: statusOf(preview, query.error),
    errorMessage: query.error?.message ?? null,
    preview,
    rows,
    ticked,
    onTick: (sessionId, on) =>
      setTickedIds((previous) => {
        const next = new Set(previous);
        if (on) next.add(sessionId);
        else next.delete(sessionId);
        return next;
      }),
    onTickAll: (on) => setTickedIds(on ? letable : new Set()),
    now,
    skew: watched === undefined ? 0 : watched.receivedAt - Date.parse(watched.preview.at),
  };
};
