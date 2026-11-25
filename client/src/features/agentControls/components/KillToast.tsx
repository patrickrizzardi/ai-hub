import type { ReactElement } from 'react';
import { useEffect } from 'react';

import { dismissKillNotice, useKillNotice } from '../logic/killNotice';
import { KillGlyph } from '../../pauseAll/components/glyphs';

/** How long the notice stays: the approved mockup's 6 s. */
const DISMISS_AFTER_MS = 6_000;

/**
 * The toast of a confirmed Kill (frame 4, state 3), bottom right above the bar: crit cross, the count
 * dropped, a dismiss button. A polite live region, so a screen reader hears it once; it leaves by
 * itself after 6 s. Mounted once, by the bar.
 */
export const KillToast = (): ReactElement => {
  const notice = useKillNotice();
  const noticeId = notice?.id;
  useEffect(() => {
    if (noticeId === undefined) return undefined;
    const timer = setTimeout(dismissKillNotice, DISMISS_AFTER_MS);
    return (): void => {
      clearTimeout(timer);
    };
  }, [noticeId]);
  return (
    <div
      role="status"
      className="pointer-events-none fixed right-4 bottom-14 z-40 max-sm:right-3 max-sm:bottom-14 max-sm:left-3"
    >
      {notice === null ? null : (
        <div className="pointer-events-auto flex items-center gap-2.5 rounded-control border border-line-strong bg-surface-2 px-3 py-2.5 text-ui shadow-float max-sm:justify-between">
          <span className="text-crit">
            <KillGlyph size={10} />
          </span>
          <span>{notice.text}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={dismissKillNotice}
            className="grid size-6 place-items-center rounded-control text-dim hover:bg-hover hover:text-fg"
          >
            <KillGlyph size={9} />
          </button>
        </div>
      )}
    </div>
  );
};
