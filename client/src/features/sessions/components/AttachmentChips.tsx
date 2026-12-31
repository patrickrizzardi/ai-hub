import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { formatBytes, isImageType, percentOf } from '../logic/upload';
import type { ShownAttachment } from '../useAttachments';
import { TypeTile } from './TypeTile';
import { LINK_CLASS } from '@/components/ui/linkClass';

/** The one line under a tray holding a file the hub does not take, so it is not in every chip. */
const attachableNote =
  'You can attach images, PDFs, text and code files, and Word, Excel and PowerPoint files.';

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
            className={cx(
              LINK_CLASS,
              'border-0 bg-transparent p-0 font-sans text-small font-medium',
            )}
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
 * What waits to go with a message, as chips above its text, in the order attached: an image has its
 * thumbnail, any other file its type tile, then the name and a bar while it uploads. A file the hub
 * will not take says why in red, and while one is there one line lists what can be attached. Each
 * chip has a remove button.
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
  <>
    <ul
      aria-label="Files to send"
      // on a phone the chips stack full width: the tray holds two and a half and scrolls the rest, so
      // eight of them never push Send off the screen
      className="m-0 flex list-none flex-wrap gap-2 px-3 pt-2.5 pb-0 @max-[620px]/pane:max-h-[148px] @max-[620px]/pane:overflow-y-auto @max-[620px]/pane:pb-1"
    >
      {attachments.map((attachment) => {
        const { phase } = attachment;
        const wrong = phase.kind === 'refused' || phase.kind === 'failed';
        const thumbnail =
          attachment.preview !== null && phase.kind !== 'refused' && isImageType(attachment.mime)
            ? attachment.preview
            : null;
        return (
          <li
            key={attachment.key}
            className={cx(
              'relative grid w-[210px] max-w-full grid-cols-[44px_minmax(0,1fr)] items-center gap-x-[9px] gap-y-0.5 rounded-control py-1.5 pr-7 pl-1.5 ring-1 ring-inset @max-[620px]/pane:w-full',
              wrong ? 'bg-crit-soft ring-crit-edge' : 'bg-surface-2 ring-line',
            )}
          >
            {thumbnail === null ? (
              <TypeTile
                name={attachment.name}
                size="chip"
                dim={phase.kind === 'refused'}
                className="row-span-2"
              />
            ) : (
              <img
                src={thumbnail}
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
                wrong ? 'text-crit' : 'text-dim',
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
    {attachments.some(
      (attachment) => attachment.phase.kind === 'refused' && attachment.phase.unsupported === true,
    ) ? (
      <p className="m-0 flex items-baseline gap-1.5 px-3 pt-2 text-small leading-[1.4] text-dim">
        <Icon name="info" size={13} className="relative top-0.5 flex-none" />
        <span>{attachableNote}</span>
      </p>
    ) : null}
  </>
);
