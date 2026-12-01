import type { ScheduledRunView } from '@shared/validation/Scheduler';
import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';
import { formatTokens } from '@/lib/tokens';

import { CONTEXT_WARN_SHARE, contextShare } from '../logic/history';

/**
 * A run's largest context: the highest share of its window any one agent of the tree reached,
 * named after the agent. 80% or more reads amber, as the session meters do. A window the hub did
 * not know shows the token count instead; no figure at all is a dash.
 */
export const ContextShare = ({
  run,
}: {
  readonly run: Pick<
    ScheduledRunView,
    'peakContextTokens' | 'peakContextWindow' | 'peakContextAgentName'
  >;
}): ReactElement => {
  const share = contextShare(run);
  if (run.peakContextTokens === null) {
    return <span className="text-dim">—</span>;
  }
  const warn = share !== null && share >= CONTEXT_WARN_SHARE;
  return (
    <>
      <span className={cx(warn && 'text-warn')}>
        {share === null ? formatTokens(run.peakContextTokens) : `${share}%`}
        {warn ? <span className="sr-only"> of its context window, nearly full</span> : null}
      </span>
      {run.peakContextAgentName === null ? null : (
        <span className="font-sans text-dim"> · {run.peakContextAgentName}</span>
      )}
    </>
  );
};
