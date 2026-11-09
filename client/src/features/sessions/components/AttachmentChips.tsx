import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { formatBytes, percentOf } from '../logic/upload';
import type { ShownAttachment } from '../useAttachments';

/** What a chip says under its name: its size and how far it has got, or why it stopped. */
const Status = ({
  attachment,
  onRetry,
}: {
  readonly attachment: ShownAttachment;
  readonly onRetry: () => void;
}): ReactElement => {
  const { phase } = attachment;
  const size = formatBytes(attachment.bytes);
  switch (phase.kind) {
    case 'refused':
      return <span>{phase.reason}</span>;
    case 'failed':
      return (
        <span className="flex flex-wrap items-baseline gap-x-2">
          {phase.message}
          <button
            type="button"
            onClick={onRetry}
            className="border-0 bg-transparent p-0 font-sans text-small font-medium text-acc underline decoration-acc-dash underline-offset-[3px]"
          >
            Retry
          </button>
        </span>
      );
    case 'done':
      return <span>{size} · ready</span>;
    case 'queued':
    case 'uploading': {
      const percent = percentOf(attachment);
      return (
        <>
          <span>
            {size} · {percent}%
          </span>
          <span
            role="progressbar"
            aria-label={`Uploading ${attachment.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="block h-[3px] overflow-hidden rounded-chip bg-surface-3"
          >
            <span
              className="block h-full rounded-[inherit] bg-acc transition-[width] duration-250"
              style={{ width: `${percent}%` }}
            />
          </span>
        </>
      );
    }
    default:
      return <span />;
  }
};

/**
 * The images waiting to go with a message, as chips above its text: a thumbnail, the name, and
 * a bar while it uploads; a file the hub will not take says why in red. Each has a remove button.
 */
export const AttachmentChips = ({
  attachments,
  onRemove,
  onRetry,
}: {
  readonly attachments: ReadonlyArray<ShownAttachment>;
  readonly onRemove: (key: string) => void;
  readonly onRetry: (key: string) => void;
}): ReactElement => (
  <ul
    aria-label="Images to send"
    // on a phone the chips stack full width: the tray holds two and a half and scrolls the rest, so
    // eight of them never push Send off the screen
    className="m-0 flex list-none flex-wrap gap-2 px-3 pt-2.5 pb-0 @max-[620px]:max-h-[148px] @max-[620px]:overflow-y-auto @max-[620px]:pb-1"
  >
    {attachments.map((attachment) => {
      const wrong = attachment.phase.kind === 'refused' || attachment.phase.kind === 'failed';
      return (
        <li
          key={attachment.key}
          className={cx(
            'relative grid w-[210px] max-w-full grid-cols-[44px_minmax(0,1fr)] items-center gap-x-[9px] gap-y-0.5 rounded-control py-1.5 pr-7 pl-1.5 ring-1 ring-inset @max-[620px]:w-full',
            wrong ? 'bg-crit-soft ring-crit-edge' : 'bg-surface-2 ring-line',
          )}
        >
          {attachment.preview === null || attachment.phase.kind === 'refused' ? (
            <span
              aria-hidden="true"
              className="row-span-2 grid size-11 place-items-center rounded-chip bg-surface-3 text-faint"
            >
              <Icon name="image" size={18} />
            </span>
          ) : (
            <img
              src={attachment.preview}
              alt=""
              className="row-span-2 block size-11 rounded-chip object-cover"
            />
          )}
          <span
            title={attachment.name}
            className="self-end truncate text-small leading-[1.2] font-medium"
          >
            {attachment.name}
          </span>
          <span
            className={cx(
              'grid gap-1 self-start font-mono text-micro leading-[1.2]',
              wrong ? 'text-crit' : 'text-faint',
            )}
          >
            <Status attachment={attachment} onRetry={() => onRetry(attachment.key)} />
          </span>
          <button
            type="button"
            aria-label={`Remove ${attachment.name}`}
            onClick={() => onRemove(attachment.key)}
            className="absolute top-1 right-1 grid size-[22px] place-items-center rounded-chip border-0 bg-transparent p-0 text-dim hover:bg-hover hover:text-fg"
          >
            <Icon name="close" size={14} />
          </button>
        </li>
      );
    })}
  </ul>
);
