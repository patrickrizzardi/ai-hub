import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';
import type { SessionView } from '@shared/validation/Session';

import { usePauseAll } from '../../pauseAll/api/pauseAll';
import { PauseGlyph, StopGlyph } from '../../pauseAll/components/glyphs';
import { useControlNames } from '../api/useControlNames';
import { holdLockLine, holdTitle } from '../logic/holds';

/*
 * What the session header says about a hold: a chip ("Paused by you · 3 waiting", "Stopped by Planner
 * #31 mid-step", "Pausing · waiting for Bash") and, under the verbs, who can release it. The setter is
 * read from the hold's owner (SessionView.hold), never from a fixed name.
 */

const chipShape =
  'inline-flex items-center gap-1.5 rounded-chip border border-warn-hair bg-warn-soft px-2 py-1.5 font-mono text-micro leading-none font-medium whitespace-nowrap text-warn';

/** How many messages the session's own hold has kept, from the owner-wide state. */
const useWaiting = (sessionId: string): number | null => {
  const { data: state } = usePauseAll();
  return state?.ownPaused.find((entry) => entry.sessionId === sessionId)?.waiting ?? null;
};

export const HoldChip = ({
  session,
  waitingFor,
}: {
  readonly session: SessionView;
  /** The tool call a pausing session is waiting on, by name; null when none is known. */
  readonly waitingFor: string | null;
}): ReactElement | null => {
  const names = useControlNames();
  const waiting = useWaiting(session.id);
  if (session.pause === 'pausing') {
    return (
      <span className={chipShape}>
        <Spinner size={11} tone="warn" label="Pausing" />
        Pausing · {waitingFor === null ? 'waiting for its tool call' : `waiting for ${waitingFor}`}
      </span>
    );
  }
  if (session.pause !== 'paused') return null;
  const { hold } = session;
  const text =
    hold === null
      ? 'Paused'
      : `${holdTitle(hold, names.agentLabel)}${hold.stopped ? ' mid-step' : ''}`;
  return (
    <span className={chipShape}>
      {hold?.stopped === true ? <StopGlyph size={10} /> : <PauseGlyph size={10} />}
      {text}
      {waiting === null ? '' : ` · ${waiting} waiting`}
    </span>
  );
};

/** The line under the verbs: who can release the hold. A lock marks a hold only you can release. */
export const HoldLockLine = ({
  session,
}: {
  readonly session: SessionView;
}): ReactElement | null => {
  const names = useControlNames([session.id]);
  if (session.pause !== 'paused' || session.hold === null) return null;
  const line = holdLockLine(session.hold, names.leadLabelsAbove(session.id));
  return (
    <p
      className={cx(
        'm-0 flex items-center gap-2 text-small',
        line.locked ? 'text-prose' : 'text-dim',
      )}
    >
      {line.locked ? (
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="flex-none text-warn"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <rect x="3" y="7" width="10" height="7" rx="1.5" />
          <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
        </svg>
      ) : null}
      {line.text}
    </p>
  );
};
