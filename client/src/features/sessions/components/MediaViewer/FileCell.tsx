import type { ReactElement } from 'react';

import type { SessionFile } from '@shared/validation/SessionFile';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { useFileGone } from '../../api/files';
import { fileUrl } from '../../api/uploads';
import type { PreviewSize } from '../../logic/pdfFirstPage';
import { opensInTab, shortTypeWords } from '../../logic/fileTypes';
import { pdfCaption } from '../../logic/sharedMedia';
import { formatBytes } from '../../logic/upload';
import { useFirstPage } from '../PdfCard';
import { TypeTile } from '../TypeTile';

const pdfPageSize: PreviewSize = { width: 120, height: 150 };

const PdfPage = ({ file }: { readonly file: SessionFile }): ReactElement => {
  const { canvas, phase } = useFirstPage(fileUrl(file.id), pdfPageSize);
  return (
    <>
      <canvas
        ref={canvas}
        className={cx(
          'h-auto! max-h-full w-auto! max-w-[62%] self-start ring-1 ring-line-strong',
          phase !== 'drawn' && 'hidden',
        )}
      />
      {phase === 'drawn' ? null : <TypeTile name={file.name} size="cell" />}
    </>
  );
};

const PageFace = ({ file }: { readonly file: SessionFile }): ReactElement =>
  file.kind === 'pdf' ? <PdfPage file={file} /> : <TypeTile name={file.name} size="cell" />;

const metaWords = (file: SessionFile): string =>
  file.kind === 'pdf' ? pdfCaption(file) : `${shortTypeWords(file)} · ${formatBytes(file.bytes)}`;

const pageLook = 'grid min-h-0 place-items-center overflow-hidden bg-bg text-inherit no-underline';
const pdfPageLook = 'grid-rows-[minmax(0,1fr)] pt-2';

export const FileCell = ({
  file,
  onOpened,
}: {
  readonly file: SessionFile;
  readonly onOpened: (file: SessionFile) => void;
}): ReactElement => {
  const gone = useFileGone(file, true);
  const url = fileUrl(file.id);
  const inTab = opensInTab(file.kind);
  const verb = inTab ? `Open ${file.name} in a new tab` : `Download ${file.name}`;
  return (
    <div
      className={cx(
        'relative grid aspect-[4/3] w-full grid-rows-[minmax(66px,1fr)_auto] overflow-clip rounded-chip bg-bg ring-1 ring-line ring-inset hover:ring-line-strong',
      )}
    >
      {gone ? (
        <div className={cx(pageLook, file.kind === 'pdf' && pdfPageLook, 'opacity-45')}>
          <PageFace file={file} />
        </div>
      ) : (
        <a
          href={url}
          title={verb}
          aria-label={verb}
          {...(inTab ? { target: '_blank', rel: 'noopener noreferrer' } : { download: file.name })}
          onClick={() => onOpened(file)}
          className={cx(pageLook, file.kind === 'pdf' && pdfPageLook, 'cursor-pointer')}
        >
          <PageFace file={file} />
        </a>
      )}
      {inTab && !gone ? (
        <Icon name="external" size={14} className="absolute top-1.5 right-1.5 text-dim" />
      ) : null}
      <div className="grid min-w-0 gap-[3px] border-t border-line bg-surface-2 py-1.5 pr-10 pl-2">
        <span
          title={file.name}
          className="line-clamp-2 text-small leading-[1.25] font-medium [overflow-wrap:anywhere] text-fg"
        >
          {file.name}
        </span>
        {gone ? (
          <span className="flex items-center gap-1 font-sans text-micro leading-[1.2] text-warn">
            <Icon name="warn" size={14} />
            No longer in the hub.
          </span>
        ) : (
          <span className="font-mono text-micro leading-[1.2] [overflow-wrap:anywhere] text-dim">
            {metaWords(file)}
          </span>
        )}
      </div>
      {gone ? null : (
        <a
          href={url}
          download={file.name}
          aria-label={`Download ${file.name}`}
          onClick={() => onOpened(file)}
          className="absolute right-1 bottom-1.5 grid size-[30px] place-items-center rounded-control text-dim hover:bg-surface-2 hover:text-fg"
        >
          <Icon name="download" size={16} />
        </a>
      )}
    </div>
  );
};
