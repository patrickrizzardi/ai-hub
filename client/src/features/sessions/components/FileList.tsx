import type { ReactElement } from 'react';

import type { SessionFile } from '@shared/validation/SessionFile';

import { Icon } from '@/components/ui/Icon';

import { useFileGone } from '../api/files';
import { fileUrl } from '../api/uploads';
import { opensInTab, typeWords } from '../logic/fileTypes';
import { formatBytes } from '../logic/upload';
import { PdfCard } from './PdfCard';
import { TypeTile } from './TypeTile';
import { VideoPlayer } from './VideoPlayer';

/**
 * One sent file: its type tile, name, and the type in words with the size. The row is a link to
 * the file. A PDF and text open in a new tab, where the browser shows them (the hub serves them
 * inline); a Word, Excel or PowerPoint file has no browser view, so its row downloads it. Download
 * sits on every row.
 */
const FileRow = ({
  file,
  checkStored = false,
}: {
  readonly file: SessionFile;
  readonly checkStored?: boolean;
}): ReactElement => {
  const url = fileUrl(file.id);
  const inTab = opensInTab(file.kind);
  const gone = useFileGone(file, checkStored);
  if (gone) {
    return <GoneRow file={file} />;
  }
  return (
    <li className="group/file grid grid-cols-[minmax(0,1fr)_auto] items-center rounded-control bg-file-row py-[5px] pr-[5px] pl-1.5 ring-1 ring-acc-hair transition-[background-color,box-shadow] duration-150 ease-out ring-inset hover:bg-file-row-hover hover:ring-acc-edge has-[.open:active]:bg-file-row-press has-[.open:focus-visible]:outline-2 has-[.open:focus-visible]:outline-offset-2 has-[.open:focus-visible]:outline-acc @max-[620px]/pane:py-1.5">
      <a
        href={url}
        title={inTab ? `Open ${file.name} in a new tab` : `Download ${file.name}`}
        {...(inTab ? { target: '_blank', rel: 'noopener noreferrer' } : { download: file.name })}
        className="open grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2.5 text-inherit no-underline outline-none"
      >
        <TypeTile name={file.name} size="row" />
        <span className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[3px]">
          <span className="flex items-center gap-[5px] text-ui leading-[1.2] font-medium">
            <span
              title={file.name}
              className="truncate decoration-acc-dash underline-offset-[3px] group-hover/file:underline"
            >
              {file.name}
            </span>
            {inTab ? (
              <Icon
                name="external"
                size={13}
                className="flex-none text-dim opacity-0 group-focus-within/file:opacity-100 group-hover/file:opacity-100 @max-[620px]/pane:hidden"
              />
            ) : null}
          </span>
          <span className="truncate font-mono text-meta leading-[1.2] text-dim">
            {typeWords(file)} · {formatBytes(file.bytes)}
          </span>
        </span>
      </a>
      <a
        href={url}
        download={file.name}
        aria-label={`Download ${file.name}`}
        className="grid size-[30px] place-items-center rounded-chip text-dim hover:bg-hover hover:text-fg @max-[620px]/pane:size-10"
      >
        <Icon name="download" size={16} />
      </a>
    </li>
  );
};

const GoneRow = ({ file }: { readonly file: SessionFile }): ReactElement => (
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
        <span className="flex items-center gap-1 text-small leading-[1.2] text-warn">
          <Icon name="warn" size={12} />
          No longer in the hub.
        </span>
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

/** A message's files as the chat shows them: a list of rows under its images, above its words. */
export const FileList = ({
  files,
  checkStored = false,
}: {
  readonly files: ReadonlyArray<SessionFile>;
  readonly checkStored?: boolean;
}): ReactElement => (
  <ul aria-label="Files" className="m-0 grid list-none gap-1 p-0">
    {files.map((file) => (
      <FileRow key={file.id} file={file} checkStored={checkStored} />
    ))}
  </ul>
);

const SharedFile = ({ file }: { readonly file: SessionFile }): ReactElement => {
  switch (file.kind) {
    case 'video':
      return <VideoPlayer file={file} />;
    case 'pdf':
      return <PdfCard file={file} />;
    case 'text':
    case 'docx':
    case 'xlsx':
    case 'pptx':
    case 'archive':
      return <FileList files={[file]} checkStored />;
    default:
      return file.kind satisfies never;
  }
};

/**
 * An agent's shared files in its turn, under the call that shared them, indented as its images are
 * and, as the image set is, no wider than 420px: a video as a player, a PDF as a preview card and
 * any other file as a download row.
 */
export const AgentFiles = ({
  files,
}: {
  readonly files: ReadonlyArray<SessionFile>;
}): ReactElement => (
  <div className="min-w-0 pl-6 max-sm:pl-0">
    <div className="grid max-w-[420px] gap-1.5">
      {files.map((file) => (
        <SharedFile key={file.id} file={file} />
      ))}
    </div>
  </div>
);
