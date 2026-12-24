import type { ReactElement } from 'react';

import type { SessionFile } from '@shared/validation/SessionFile';

import { Icon } from '@/components/ui/Icon';

import { typeWords } from '../logic/fileTypes';
import { formatBytes } from '../logic/upload';
import { TypeTile } from './TypeTile';

const GoneWarning = (): ReactElement => (
  <span className="flex items-center gap-1 text-small leading-[1.2] text-warn">
    <Icon name="warn" size={12} />
    No longer in the hub.
  </span>
);

export const GoneRow = ({
  file,
  placement = 'chat',
}: {
  readonly file: SessionFile;
  readonly placement?: 'chat' | 'media';
}): ReactElement =>
  placement === 'media' ? (
    <li className="grid items-center rounded-control bg-file-row px-1.5 py-1.5 ring-1 ring-acc-hair ring-inset">
      <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2.5">
        <TypeTile name={file.name} size="row" dim />
        <span className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[3px]">
          <span className="text-ui leading-[1.25] font-medium [overflow-wrap:anywhere]">
            {file.name}
          </span>
          <GoneWarning />
        </span>
      </div>
    </li>
  ) : (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center rounded-control bg-file-row py-[5px] pr-[5px] pl-1.5 ring-1 ring-acc-hair ring-inset @max-[620px]/pane:py-1.5">
      <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2.5">
        <TypeTile name={file.name} size="row" dim />
        <span className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[3px]">
          <span className="text-ui leading-[1.2] font-medium [overflow-wrap:anywhere]">
            {file.name}
          </span>
          <span className="font-mono text-meta leading-[1.2] text-dim">
            {typeWords(file)} · {formatBytes(file.bytes)}
          </span>
          <GoneWarning />
        </span>
      </div>
      <button
        type="button"
        disabled
        aria-label="Download unavailable"
        className="grid size-[30px] place-items-center rounded-chip text-faint @max-[620px]/pane:size-10"
      >
        <Icon name="download" size={16} />
      </button>
    </li>
  );
