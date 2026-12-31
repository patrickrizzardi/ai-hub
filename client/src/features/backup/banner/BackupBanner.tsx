import type { ReactElement, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import type { BannerTone } from '@/components/ui/Banner';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { useNow } from '@/lib/clock';
import { formatElapsed } from '@/lib/duration';
import type { BackupView } from '@shared/validation/Backup';

import { formatSize } from '../../toolchains/logic/format';
import { formatUtc } from '../components/LastRun';
import { formatRunDuration, nextRunAfter } from '../logic/runTimes';
import type { BackupBannerState, BannerFace } from './useBackupBanner';
import { LINK_CLASS } from '@/components/ui/linkClass';
import { cx } from '@/lib/cx';

/** A finished banner clears itself after this long, unless the pointer or focus is in it. */
export const FINISHED_VISIBLE_MS = 10_000;
/** How long the strip fades out before its row collapses (the Notes frame's "Strip leaves"). */
export const LEAVE_MS = 100;
/** A running banner marks its byte count as old once the hub has been silent this long. */
const STALE_AFTER_SECONDS = 30;

const Sep = ({ phoneHidden = false }: { readonly phoneHidden?: boolean }): ReactElement => (
  <span className={phoneHidden ? 'px-[5px] text-dim max-[640px]:hidden' : 'px-[5px] text-dim'}>
    ·
  </span>
);

const Mono = ({
  dim = false,
  children,
}: {
  readonly dim?: boolean;
  readonly children: ReactNode;
}): ReactElement => (
  <span className={dim ? 'font-mono whitespace-nowrap text-dim' : 'font-mono whitespace-nowrap'}>
    {children}
  </span>
);

/** The way to the page that holds the fix or the result; on a phone it takes its own line. */
const SettingsLink = (): ReactElement => (
  <>
    <Sep phoneHidden />
    <span className="max-[640px]:block">
      <Link to="/settings/backups" className={cx(LINK_CLASS, 'whitespace-nowrap')}>
        Settings › Backups
      </Link>
    </span>
  </>
);

const RunningText = ({
  view,
  receivedAt,
}: {
  readonly view: BackupView;
  readonly receivedAt: number;
}): ReactElement => {
  const now = useNow();
  const { status } = view;
  const elapsedMs = status.startedAt === null ? 0 : now - Date.parse(status.startedAt);
  const silentSeconds = Math.floor((now - receivedAt) / 1_000);
  const started = status.bytesUploaded !== null && status.bytesUploaded > 0;
  const stale = started && silentSeconds >= STALE_AFTER_SECONDS;
  return (
    <>
      <b>Backing up the database.</b>{' '}
      {started && status.bytesUploaded !== null ? (
        <>
          <Mono dim={stale}>{formatSize(status.bytesUploaded)}</Mono>{' '}
          {stale ? (
            <span className="text-dim">
              uploaded, no update for <Mono>{silentSeconds} s</Mono>
            </span>
          ) : (
            'uploaded'
          )}
        </>
      ) : (
        <>
          Starting<span className="text-dim">, nothing uploaded yet</span>
        </>
      )}
      <Sep />
      <span className="text-dim">
        {status.lastSuccessSizeBytes === null ? (
          'no earlier backup to compare'
        ) : (
          <>
            last backup <Mono>{formatSize(status.lastSuccessSizeBytes)}</Mono>
            {status.lastSuccessDurationMs === null ? null : (
              <>
                {' '}
                in <Mono>{formatRunDuration(status.lastSuccessDurationMs)}</Mono>
              </>
            )}
          </>
        )}
      </span>
      <Sep />
      <Mono>{formatElapsed(elapsedMs)}</Mono>{' '}
      {status.startedAt === null ? null : (
        <span className="text-dim max-[640px]:hidden">
          elapsed, started <Mono>{formatUtc(status.startedAt).slice(11)}</Mono>
        </span>
      )}
      <SettingsLink />
    </>
  );
};

const FinishedText = ({ view }: { readonly view: BackupView }): ReactElement => (
  <>
    <b>Backup finished.</b>{' '}
    <Mono>{view.status.sizeBytes === null ? '—' : formatSize(view.status.sizeBytes)}</Mono> in{' '}
    <Mono>{view.status.durationMs === null ? '—' : formatRunDuration(view.status.durationMs)}</Mono>
    , checked in the bucket.
    <SettingsLink />
  </>
);

const FailedText = ({ view }: { readonly view: BackupView }): ReactElement => {
  const { status } = view;
  const nextRun =
    view.configured && view.runsInThisEnvironment && status.startedAt !== null
      ? nextRunAfter(new Date(status.startedAt), view.runTime)
      : null;
  return (
    <>
      <b>Backup failed</b>
      {status.durationMs === null ? null : (
        <>
          {' '}
          after <Mono>{formatRunDuration(status.durationMs)}</Mono>
        </>
      )}
      .
      {status.error === null ? null : (
        <> {/[.!?]$/.test(status.error) ? status.error : `${status.error}.`}</>
      )}{' '}
      Earlier backups are untouched
      {nextRun === null ? (
        '.'
      ) : (
        <>
          ; the next run is <Mono>{formatUtc(nextRun.toISOString())}</Mono>.
        </>
      )}
      <SettingsLink />
    </>
  );
};

/** What a screen reader hears of a run: its start and its end, never the ticking numbers. */
const announcementOf = ({ face, view }: BackupBannerState): string => {
  if (face === 'running') {
    return 'Database backup started';
  }
  if (face === 'failed') {
    return '';
  }
  const size = view.status.sizeBytes === null ? 'size unknown' : formatSize(view.status.sizeBytes);
  const duration =
    view.status.durationMs === null ? 'unknown time' : formatRunDuration(view.status.durationMs);
  return `Backup finished, ${size} in ${duration}`;
};

const faceTones: Record<BannerFace, BannerTone> = {
  running: 'neutral',
  finished: 'ok',
  failed: 'crit',
};

/**
 * The hub-wide backup banner row (docs/design/ui-standards.md, "Backup banner"): the shared Banner
 * with a Dismiss beside it, laid out as the Notes page's NoticeBar is. Running is neutral with a
 * spinner and no percentage (the dump's final size is unknown); finished is ok and clears itself
 * after 10 s, held while the pointer or focus is inside; failed is crit, an alert, and stays.
 */
export const BackupBanner = ({ state }: { readonly state: BackupBannerState }): ReactElement => {
  const { face, view, receivedAt, dismiss } = state;
  const [pointerInside, setPointerInside] = useState(false);
  const [focusInside, setFocusInside] = useState(false);
  const held = pointerInside || focusInside;
  // the face that is fading out; a new face arriving meanwhile cancels the exit
  const [leavingFace, setLeavingFace] = useState<BannerFace | null>(null);
  const leaving = leavingFace === face;
  // the timers must not restart when the parent renders (dismiss is a new function each time)
  const latestDismiss = useRef(dismiss);
  useEffect(() => {
    latestDismiss.current = dismiss;
  });

  useEffect(() => {
    if (face !== 'finished' || held || leaving) {
      return undefined;
    }
    const timer = setTimeout(() => setLeavingFace(face), FINISHED_VISIBLE_MS);
    return (): void => clearTimeout(timer);
  }, [face, held, leaving]);

  // the row collapses once the fade-out is done
  useEffect(() => {
    if (!leaving) {
      return undefined;
    }
    const timer = setTimeout(() => latestDismiss.current(), LEAVE_MS);
    return (): void => clearTimeout(timer);
  }, [leaving]);

  // A live region that arrives already holding its text is announced inconsistently, so the
  // hidden text is put in once the region is in the page.
  const spoken = announcementOf(state);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    setAnnouncement(spoken);
  }, [spoken]);

  const banner = (
    <Banner
      tone={faceTones[face]}
      role={face === 'failed' ? 'alert' : 'none'}
      icon={
        face === 'running' ? (
          <span aria-hidden="true" className="mt-0.5 flex">
            <Spinner size={16} />
          </span>
        ) : undefined
      }
    >
      <span
        // the ticking numbers stay out of the strip's status region; a failure has none, and an
        // alert's text must be read whole when it appears
        aria-live={face === 'failed' ? undefined : 'off'}
        className="[overflow-wrap:anywhere]"
      >
        {face === 'running' ? <RunningText view={view} receivedAt={receivedAt} /> : null}
        {face === 'finished' ? <FinishedText view={view} /> : null}
        {face === 'failed' ? <FailedText view={view} /> : null}
      </span>
    </Banner>
  );

  return (
    <div
      role={face === 'failed' ? undefined : 'status'}
      onMouseEnter={() => setPointerInside(true)}
      onMouseLeave={() => setPointerInside(false)}
      onFocus={() => setFocusInside(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocusInside(false);
        }
      }}
      className={`flex items-start gap-2.5 bg-region px-[18px] py-2 max-[640px]:px-3.5 ${
        leaving ? 'animate-banner-out' : ''
      }`}
    >
      <span className="sr-only">{announcement}</span>
      <div key={face} className="min-w-0 flex-1 animate-banner-in">
        {banner}
      </div>
      <Button
        variant="ghost"
        iconOnly
        aria-label="Dismiss"
        onClick={() => setLeavingFace(face)}
        className="max-[640px]:-mx-1.5 max-[640px]:-my-1 max-[640px]:size-11"
      >
        <Icon name="close" size={14} />
      </Button>
    </div>
  );
};
