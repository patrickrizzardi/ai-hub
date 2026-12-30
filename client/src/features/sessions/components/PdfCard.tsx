import type { ReactElement, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { SessionFile } from '@shared/validation/SessionFile';

import { buttonClasses } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import { useFileGone } from '../api/files';
import { fileUrl } from '../api/uploads';
import type { PreviewSize } from '../logic/pdfFirstPage';
import { drawFirstPage, PREVIEW_HEIGHT, PREVIEW_WIDTH } from '../logic/pdfFirstPage';
import { pdfCaption } from '../logic/sharedMedia';
import { GoneRow } from './GoneRow';

type Phase = 'drawing' | 'drawn' | 'none';

export const useFirstPage = (
  url: string,
  size?: PreviewSize,
): { canvas: RefObject<HTMLCanvasElement | null>; phase: Phase } => {
  const [phase, setPhase] = useState<Phase>('drawing');
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const target = canvas.current;
    if (target === null) {
      return undefined;
    }
    const cancel = new AbortController();
    drawFirstPage(url, target, cancel.signal, size).then(
      () => setPhase('drawn'),
      () => {
        if (!cancel.signal.aborted) {
          setPhase('none');
        }
      },
    );
    return (): void => cancel.abort();
  }, [url, size]);

  return { canvas, phase };
};

const PagePreview = ({
  canvas,
  phase,
}: {
  readonly canvas: RefObject<HTMLCanvasElement | null>;
  readonly phase: Phase;
}): ReactElement => (
  <div
    aria-hidden="true"
    style={{ width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }}
    className={cx(
      'relative grid flex-none place-items-center overflow-hidden rounded-chip',
      phase === 'drawn' ? 'bg-[#f6f7f9]' : 'bg-surface-3',
    )}
  >
    <canvas ref={canvas} className={cx(phase !== 'drawn' && 'hidden')} />
    {phase === 'drawing' ? <Spinner size={14} label="Drawing the first page" /> : null}
    {phase === 'none' ? (
      <span className="font-mono text-[11px] leading-none font-semibold text-prose">PDF</span>
    ) : null}
  </div>
);

const LivePdfCard = ({ file }: { readonly file: SessionFile }): ReactElement => {
  const url = fileUrl(file.id);
  const { canvas, phase } = useFirstPage(url);
  return (
    <div className="group/pdf relative flex w-full max-w-[420px] gap-3 rounded-control bg-file-row p-2 ring-1 ring-acc-hair transition-[background-color,box-shadow] duration-150 ease-out ring-inset hover:bg-file-row-hover hover:ring-acc-edge">
      <PagePreview canvas={canvas} phase={phase} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="text-row leading-[1.3] [overflow-wrap:anywhere]">{file.name}</div>
        <div className="font-mono text-small leading-[1.3] text-dim">{pdfCaption(file)}</div>
        {phase === 'none' ? (
          <div role="status" className="mt-1 text-small leading-[1.3] text-dim">
            No preview: this PDF could not be drawn.
          </div>
        ) : null}
        <div className="mt-auto flex flex-wrap gap-1.5 pt-2">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            title={`Open ${file.name} in a new tab`}
            className={cx(
              buttonClasses('secondary', 'sm'),
              "min-h-7 after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc",
            )}
          >
            <Icon name="external" size={13} />
            Open
          </a>
          <a
            href={url}
            download={file.name}
            aria-label={`Download ${file.name}`}
            className={cx(
              buttonClasses('ghost', 'sm'),
              'relative z-10 min-h-7 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc',
            )}
          >
            <Icon name="download" size={13} />
            Download
          </a>
        </div>
      </div>
    </div>
  );
};

export const PdfCard = ({ file }: { readonly file: SessionFile }): ReactElement => {
  const gone = useFileGone(file, true);
  if (gone) {
    return (
      <ul aria-label="Files" className="m-0 grid list-none gap-1 p-0">
        <GoneRow file={file} />
      </ul>
    );
  }
  return <LivePdfCard file={file} />;
};
