import type { ReactElement, Ref } from 'react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import { useMediaProbe } from '../api/media';
import { proofMediaUrl } from '../logic/proofFrames';
import { useRememberedPlaybackRate } from '../useRememberedPlaybackRate';

const SLOW_LOAD_MS = 1000;

type MediaKind = 'video' | 'screenshot';

interface ProofMediaProps {
  readonly kind: MediaKind;
  readonly mediaId: string;
  readonly label: string;
  readonly videoRef?: Ref<HTMLVideoElement> | undefined;
  readonly onVideoMetadata?: ((durationSeconds: number) => void) | undefined;
  readonly onImageSize?: ((size: { width: number; height: number }) => void) | undefined;
  readonly onTime?: ((seconds: number) => void) | undefined;
  readonly className?: string;
  readonly mediaClassName?: string;
  readonly imageClassName?: string;
}

const StageNotice = ({
  icon,
  title,
  children,
  action,
}: {
  readonly icon: ReactElement;
  readonly title: string;
  readonly children: string;
  readonly action?: ReactElement | undefined;
}): ReactElement => (
  <div
    role="status"
    className="m-auto grid max-w-[360px] justify-items-center gap-2 px-4 py-10 text-center"
  >
    <span className="flex items-center gap-2 text-ui font-medium text-fg">
      {icon}
      {title}
    </span>
    <span className="text-label leading-normal text-dim">{children}</span>
    {action}
  </div>
);

export const ProofMedia = ({
  kind,
  mediaId,
  label,
  videoRef,
  onVideoMetadata,
  onImageSize,
  onTime,
  className,
  mediaClassName,
  imageClassName,
}: ProofMediaProps): ReactElement => {
  const url = proofMediaUrl(mediaId);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);
  const probe = useMediaProbe(`${url}?attempt=${attempt}`, failed);
  const { attachVideo, onRateChange } = useRememberedPlaybackRate(videoRef);

  useEffect(() => {
    setFailed(false);
    setReady(false);
    setSlow(false);
    const timer = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return (): void => clearTimeout(timer);
  }, [mediaId, attempt]);

  const noun = kind === 'video' ? 'video' : 'screenshot';
  const gone = failed && probe.data?.status === 404;
  const retry = (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => {
        setAttempt((held) => held + 1);
      }}
    >
      <Icon name="retry" size={13} />
      Try again
    </Button>
  );

  if (gone) {
    return (
      <div className={cx('flex size-full', className)}>
        <StageNotice
          icon={<Icon name="clock" size={15} className="text-dim" />}
          title={`This ${noun} no longer exists`}
        >
          The hub keeps proof for 30 days after a PR closes, then deletes it.
        </StageNotice>
      </div>
    );
  }
  if (failed) {
    const status = probe.isPending ? null : (probe.data?.status ?? null);
    return (
      <div className={cx('flex size-full', className)}>
        <StageNotice
          icon={<Icon name="crossCircle" size={15} className="text-crit" />}
          title={`The ${noun} didn’t load`}
          action={probe.isPending ? undefined : retry}
        >
          {status === null
            ? `The hub could not be reached for media ${mediaId}. Nothing is lost; the frame and its details are still here.`
            : `The hub answered ${status} for media ${mediaId}. Nothing is lost; the frame and its details are still here.`}
        </StageNotice>
      </div>
    );
  }

  return (
    <div className={cx('relative flex size-full items-center justify-center', className)}>
      {ready || !slow ? null : (
        <div
          role="status"
          className="absolute inset-0 z-[1] flex items-center justify-center gap-2 text-ui text-dim"
        >
          <Spinner size={13} label={`Loading the ${noun}`} />
          Loading the {noun}…
        </div>
      )}
      {kind === 'video' ? (
        <video
          key={attempt}
          ref={attachVideo}
          src={url}
          controls
          preload="metadata"
          aria-label={label}
          onLoadedMetadata={(event) => {
            setReady(true);
            onVideoMetadata?.(event.currentTarget.duration);
          }}
          onRateChange={onRateChange}
          onTimeUpdate={(event) => onTime?.(event.currentTarget.currentTime)}
          onError={() => setFailed(true)}
          className={cx('max-h-full max-w-full bg-black', mediaClassName)}
        />
      ) : (
        <img
          key={attempt}
          src={url}
          alt={label}
          onLoad={(event) => {
            setReady(true);
            onImageSize?.({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            });
          }}
          onError={() => setFailed(true)}
          className={cx('block max-w-none', imageClassName)}
        />
      )}
    </div>
  );
};
