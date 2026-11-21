import type { RefObject } from 'react';

import type { ArtifactKind } from '@shared/validation/Artifact';

import type { ArtifactMark } from './api/types';
import type { FrameBridge } from './components/ArtifactFrame';
import { badgeOf } from './logic/marks';

/** How much of the page is kept above and left of a mark when it is scrolled to. */
const SCROLL_MARGIN = { x: 200, y: 150 };

interface RevealTarget {
  readonly kind: ArtifactKind;
  readonly bridge: RefObject<FrameBridge | null>;
  readonly canvasRef: RefObject<HTMLDivElement | null>;
  readonly documentRef: RefObject<HTMLDivElement | null>;
}

/** Scrolls the artifact so a mark is in view: inside the frame for HTML, the canvas for Markdown. */
export const revealMark = (target: RevealTarget, mark: ArtifactMark): void => {
  const { kind, bridge, canvasRef, documentRef } = target;
  const at = badgeOf(mark.shape);
  if (kind === 'html') {
    bridge.current?.scrollTo(
      Math.max(0, at.x - SCROLL_MARGIN.x),
      Math.max(0, at.y - SCROLL_MARGIN.y),
    );
    return;
  }
  if (canvasRef.current !== null && documentRef.current !== null) {
    const top =
      documentRef.current.getBoundingClientRect().top -
      canvasRef.current.getBoundingClientRect().top +
      canvasRef.current.scrollTop;
    canvasRef.current.scrollTo({ top: Math.max(0, top + at.y - SCROLL_MARGIN.y) });
  }
};
