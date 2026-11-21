import type { ReactElement, ReactNode, RefObject } from 'react';

import { Markdown } from '@/components/ui/Markdown';

import type { ArtifactDetail } from '../api/types';
import type { FrameBridge, FrameMetrics } from './ArtifactFrame';
import { ArtifactFrame } from './ArtifactFrame';

interface ViewerStageProps {
  readonly artifact: ArtifactDetail;
  readonly bridge: RefObject<FrameBridge | null>;
  /** The element the artifact is drawn in; marks are measured from it. */
  readonly documentRef: RefObject<HTMLDivElement | null>;
  /** The scrolling area of a Markdown artifact. */
  readonly canvasRef: RefObject<HTMLDivElement | null>;
  readonly onMetrics: (metrics: FrameMetrics) => void;
  /** The marks overlay, given the classes that place it over the artifact's own box. */
  readonly overlay: (className: string) => ReactElement;
  /** The comment box of a mark just drawn. */
  readonly popover: ReactNode;
}

/**
 * The artifact itself, with the overlay on top. HTML fills the area in its sandboxed frame and
 * scrolls inside it; Markdown is the hub's renderer in a reading column that scrolls with the page.
 */
export const ViewerStage = ({
  artifact,
  bridge,
  documentRef,
  canvasRef,
  onMetrics,
  overlay,
  popover,
}: ViewerStageProps): ReactElement => {
  if (artifact.kind === 'html') {
    return (
      <div className="relative min-h-0 flex-1 p-5 max-sm:p-0">
        <div
          ref={documentRef}
          className="relative size-full overflow-hidden rounded-control ring-1 ring-line-strong max-sm:rounded-none max-sm:ring-0"
        >
          <ArtifactFrame
            html={artifact.content}
            title={artifact.title}
            bridgeRef={bridge}
            onMetrics={onMetrics}
          />
          {overlay('inset-0 size-full')}
          {popover}
        </div>
      </div>
    );
  }
  return (
    <div ref={canvasRef} className="relative min-h-0 flex-1 overflow-auto p-5 max-sm:p-0">
      <div ref={documentRef} className="relative mx-auto max-w-[760px] px-2 pt-2 pb-10 max-sm:px-3">
        <div data-artifact-root>
          <Markdown source={artifact.content} />
        </div>
        {overlay('top-0 -left-6 h-full w-[calc(100%+3rem)]')}
        {popover}
      </div>
    </div>
  );
};
