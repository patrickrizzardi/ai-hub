import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';

import type { LiveWorkFeed } from '../api/liveWork';
import type { Lane } from '../logic/lanes';
import { noChanges } from '../logic/liveWork';
import type { WorktreeRow } from '../logic/worktrees';
import { EmptyLine, PausedLine } from './FeedLines';

/** A dismissible red line under the strips: a refusal of something the owner asked for. */
const FailureBand = ({
  message,
  onDismiss,
}: {
  readonly message: string;
  readonly onDismiss: () => void;
}): ReactElement => (
  <div className="flex flex-none items-center gap-3 border-b border-line-solid bg-rail px-3.5 py-[7px] text-label leading-[1.4] max-[760px]:px-3">
    <span role="alert" className="min-w-0 flex-1 text-crit">
      <span aria-hidden="true">✕ </span>
      {message}
    </span>
    <Button variant="secondary" size="sm" onClick={onDismiss}>
      Dismiss
    </Button>
  </div>
);

/** What sits under the strips: the paused or empty feed line, then a red line per refusal the owner has not dismissed. */
export const StripBands = ({
  rows,
  lanes,
  feed,
  failures,
  onOpenSessions,
}: {
  readonly rows: ReadonlyArray<WorktreeRow>;
  readonly lanes: ReadonlyMap<number, Lane>;
  readonly feed: LiveWorkFeed;
  readonly failures: ReadonlyArray<{
    readonly message: string | null;
    readonly onDismiss: () => void;
  }>;
  readonly onOpenSessions: () => void;
}): ReactElement => (
  <>
    {feed.status === 'paused' ? <PausedLine feed={feed} /> : null}
    {feed.status === 'live' && feed.data !== null && noChanges(feed.data) ? (
      <EmptyLine rows={rows} lanes={lanes} data={feed.data} onOpenSessions={onOpenSessions} />
    ) : null}
    {failures.map(({ message, onDismiss }) =>
      message === null ? null : (
        <FailureBand key={message} message={message} onDismiss={onDismiss} />
      ),
    )}
  </>
);
