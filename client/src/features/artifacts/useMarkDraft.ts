import type { RefObject } from 'react';
import { useState } from 'react';

import { inBackground } from '@/lib/background';

import { useAddMark } from './api/queries';
import type { ArtifactDetail, MarkShape } from './api/types';
import type { ElementReport, FrameBridge } from './components/ArtifactFrame';
import { describeElement } from './logic/describeElement';
import type { Point } from './logic/marks';
import { anchorOf } from './logic/marks';

/** The Markdown overlay reaches this far past the reading column on each side, so marks can hang off it. */
export const MARKDOWN_BLEED = 24;

const NOTHING: ElementReport = { selector: null, snippet: null };

/** A mark just drawn, waiting for its comment. */
export interface Draft {
  readonly shape: MarkShape;
  /** The version the mark is drawn on, fixed when it was drawn even if an agent updates meanwhile. */
  readonly version: number;
  /** What the page says is under the mark; null until it answers. */
  readonly element: ElementReport | null;
}

interface MarkDraftInput {
  readonly artifact: ArtifactDetail;
  readonly bridge: RefObject<FrameBridge | null>;
  /** The element the artifact is drawn in, for a Markdown artifact's element lookup. */
  readonly documentRef: RefObject<HTMLDivElement | null>;
  /** The frame's scroll, which a point is moved by to reach the frame's own viewport. */
  readonly scroll: Point;
  /** A mark was saved: it becomes the selected one. */
  readonly onSaved: (markId: number) => void;
  /** Screen px per page px, for an artifact shown scaled (a board's frame); 1 when not. */
  readonly scale?: number;
}

export interface MarkDraftState {
  readonly draft: Draft | null;
  /** The number the mark being drawn will carry. */
  readonly nextNumber: number;
  readonly saving: boolean;
  /** Why the last save failed, in words to show. */
  readonly problem: string | null;
  readonly draw: (shape: MarkShape) => void;
  readonly save: (comment: string) => void;
  readonly discard: () => void;
}

/**
 * Drawing a mark: the shape waits for a comment, the element under it is looked up (asked of the
 * sandboxed page for HTML, read from the hub's own page for Markdown), and a saved mark goes to
 * the hub with the version it was drawn on. A mark cannot be saved without a comment.
 */
export const useMarkDraft = ({
  artifact,
  bridge,
  documentRef,
  scroll,
  onSaved,
  scale = 1,
}: MarkDraftInput): MarkDraftState => {
  const [draft, setDraft] = useState<Draft | null>(null);
  const addMark = useAddMark(artifact.id);
  const nextNumber = Math.max(0, ...artifact.marks.map((mark) => mark.number)) + 1;

  const elementAt = async (point: Point): Promise<ElementReport> => {
    if (artifact.kind === 'html') {
      return (await bridge.current?.elementAt(point.x - scroll.x, point.y - scroll.y)) ?? NOTHING;
    }
    const box = documentRef.current?.getBoundingClientRect();
    if (box === undefined) {
      return NOTHING;
    }
    const found = globalThis.document
      .elementsFromPoint(box.left + (point.x - MARKDOWN_BLEED) * scale, box.top + point.y * scale)
      .find(
        (element) => documentRef.current?.contains(element) && !(element instanceof SVGElement),
      );
    const root = found?.closest('[data-artifact-root]') ?? undefined;
    return found === undefined ? NOTHING : describeElement(found, root);
  };

  const draw = async (shape: MarkShape): Promise<void> => {
    addMark.reset();
    setDraft({ shape, version: artifact.version, element: null });
    const element = await elementAt(anchorOf(shape));
    setDraft((held) => (held !== null && held.shape === shape ? { ...held, element } : held));
  };

  const save = (comment: string): void => {
    if (draft === null) {
      return;
    }
    addMark.mutate(
      {
        version: draft.version,
        shape: draft.shape,
        comment,
        elementSelector: draft.element?.selector ?? null,
        elementSnippet: draft.element?.snippet ?? null,
      },
      {
        onSuccess: (mark) => {
          setDraft(null);
          onSaved(mark.id);
        },
      },
    );
  };

  return {
    draft,
    nextNumber,
    saving: addMark.isPending,
    problem: addMark.isError ? addMark.error.message : null,
    draw: (shape: MarkShape): void => inBackground(draw(shape)),
    save,
    discard: (): void => setDraft(null),
  };
};
