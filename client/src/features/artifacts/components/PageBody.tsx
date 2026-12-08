import type { ReactElement, RefObject } from 'react';

import { Markdown } from '@/components/ui/Markdown';

import type { ArtifactFrame } from '../api/types';
import type { PageKind } from '../logic/proofFrames';
import { ProofMedia } from './ProofMedia';
import { RepoProblemStage } from './RepoProblemStage';

interface PageBodyProps {
  readonly page: PageKind;
  readonly frame: ArtifactFrame;
  readonly artifactId: string;
  readonly documentRef: RefObject<HTMLDivElement | null>;
  readonly onImageSize?: ((size: { width: number; height: number }) => void) | undefined;
}

/** What a frame shows in the hub's own scrolling page, when it is not a sandboxed HTML page. */
export const PageBody = ({
  page,
  frame,
  artifactId,
  documentRef,
  onImageSize,
}: PageBodyProps): ReactElement => {
  if (page === 'repoProblem') {
    return (
      <div ref={documentRef} className="relative size-full">
        <div data-artifact-root className="size-full">
          <RepoProblemStage artifactId={artifactId} repo={frame.repo} />
        </div>
      </div>
    );
  }
  if (page === 'screenshot') {
    return (
      <div ref={documentRef} className="relative mx-auto w-fit">
        <div data-artifact-root>
          <ProofMedia
            kind="screenshot"
            mediaId={frame.content}
            label={frame.label}
            onImageSize={onImageSize}
            className="!size-auto"
          />
        </div>
      </div>
    );
  }
  return (
    <div ref={documentRef} className="relative mx-auto max-w-[760px] px-2 pt-2 pb-10 max-sm:px-3">
      <div data-artifact-root>
        {page === 'text' ? (
          <pre className="m-0 font-mono text-ui leading-normal break-words whitespace-pre-wrap text-prose">
            {frame.content}
          </pre>
        ) : (
          <Markdown source={frame.content} />
        )}
      </div>
    </div>
  );
};
