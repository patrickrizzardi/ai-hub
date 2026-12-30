import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';
import type { PauseAllState } from '@shared/validation/PauseAll';

import { pauseCountsOf } from '../logic/pauseView';
import { countRunning } from '../logic/runningSet';
import { PauseGlyph } from './glyphs';

/*
 * The Agents pane header's run badges (Pause all frame C, states 1 to 5): running and paused while
 * nothing is paused owner-wide; while Pause all stands, how many agents are still stopping, how
 * many are held and how many are paused on their own, and once every run has stopped, how many
 * are paused in all and how many messages wait.
 */
export const PaneRunBadges = ({
  treeSessionIds,
  state,
}: {
  /** The sessions of the page's tree: those the server counts as running give the badge while nothing is paused. */
  readonly treeSessionIds: ReadonlyArray<string>;
  readonly state: PauseAllState | undefined;
}): ReactElement | null => {
  if (state === undefined) return null;
  if (!state.allPaused) {
    return (
      <>
        <Badge tone="ok">
          <StatusDot status="ok" label="running" />
          {countRunning(state, treeSessionIds)} running
        </Badge>
        {state.pausedOwn === 0 ? null : <Badge>{state.pausedOwn} paused</Badge>}
      </>
    );
  }
  const counts = pauseCountsOf(state);
  if (counts.stopping > 0) {
    return (
      <>
        <Badge tone="warn">
          <Spinner size={10} tone="warn" label="Stopping" />
          {counts.stopping} stopping
        </Badge>
        <Badge tone="warn">
          <PauseGlyph size={10} />
          {counts.held} held
        </Badge>
        {state.pausedOwn === 0 ? null : <Badge>{state.pausedOwn} paused</Badge>}
      </>
    );
  }
  return (
    <>
      <Badge tone="warn">
        <PauseGlyph size={10} />
        {counts.held + state.pausedOwn} paused
      </Badge>
      <Badge>{plural(state.held, 'message')} waiting</Badge>
    </>
  );
};
