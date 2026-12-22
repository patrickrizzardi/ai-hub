import { useCallback, useEffect, useRef, useState } from 'react';

import type { ApiError } from '../library/api/http';
import { NO_ANSWER_STATUS } from '../library/api/http';
import { useDeleteMark, useEditMark, useUndeleteMark } from './api/queries';
import type { ArtifactMark, MarkShape } from './api/types';

export const UNDO_SHOWN_MS = 10_000;
export const SAVED_SHOWN_MS = 4_000;

export interface SaveProblem {
  readonly kind: 'failed' | 'deleted';
  readonly text: string;
}

export interface Redraw {
  readonly markId: number;
  readonly shape: MarkShape | null;
}

export interface MarkEditing {
  readonly editing: ArtifactMark | null;
  readonly saving: boolean;
  readonly saveProblem: SaveProblem | null;
  readonly redraw: Redraw | null;
  readonly redrawOnPage: (Redraw & { readonly frameId: string }) | null;
  readonly redrawHint: { readonly tool: MarkShape['type']; readonly number: number } | null;
  readonly savedId: number | null;
  readonly undoing: ReadonlyMap<number, ArtifactMark>;
  readonly rowProblems: ReadonlyMap<number, string>;
  readonly startEdit: (mark: ArtifactMark) => void;
  readonly cancelEdit: () => void;
  readonly save: (comment: string) => void;
  readonly startRedraw: () => void;
  readonly redrawn: (shape: MarkShape) => void;
  readonly cancelRedraw: () => void;
  readonly remove: (mark: ArtifactMark) => void;
  readonly undo: (markId: number) => void;
}

const sameShape = (a: MarkShape, b: MarkShape): boolean => JSON.stringify(a) === JSON.stringify(b);

const problemOf = (error: ApiError, what: string): string =>
  error.status === NO_ANSWER_STATUS
    ? `The hub didn't answer. ${what}`
    : `${error.message}. ${what}`;

export const useMarkEditing = (
  artifactId: string,
  onTool: (shape: MarkShape['type']) => void,
): MarkEditing => {
  const editMark = useEditMark(artifactId);
  const deleteMark = useDeleteMark(artifactId);
  const undeleteMark = useUndeleteMark(artifactId);
  const [editing, setEditing] = useState<ArtifactMark | null>(null);
  const [saveProblem, setSaveProblem] = useState<SaveProblem | null>(null);
  const [redraw, setRedraw] = useState<Redraw | null>(null);
  const [savedId, setSavedId] = useState<number | null>(null);
  const [undoing, setUndoing] = useState<ReadonlyMap<number, ArtifactMark>>(new Map());
  const [rowProblems, setRowProblems] = useState<ReadonlyMap<number, string>>(new Map());
  const timers = useRef(new Set<number>());
  useEffect(
    () => (): void => {
      for (const timer of timers.current) window.clearTimeout(timer);
    },
    [],
  );
  const later = (run: () => void, ms: number): void => {
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      run();
    }, ms);
    timers.current.add(timer);
  };
  const setProblem = (markId: number, text: string | null): void =>
    setRowProblems((held) => {
      const next = new Map(held);
      if (text === null) next.delete(markId);
      else next.set(markId, text);
      return next;
    });

  const closeEdit = (): void => {
    setEditing(null);
    setRedraw(null);
    setSaveProblem(null);
    editMark.reset();
  };

  const cancelRedraw = useCallback(
    (): void => setRedraw((held) => (held === null ? null : { ...held, shape: null })),
    [],
  );

  const save = (comment: string): void => {
    if (editing === null) return;
    const redrawnShape = redraw?.shape ?? null;
    const commentChanged = comment !== editing.comment;
    const shapeEdit =
      redrawnShape !== null && !sameShape(redrawnShape, editing.shape)
        ? { shape: redrawnShape }
        : {};
    if (!commentChanged && !('shape' in shapeEdit)) {
      closeEdit();
      return;
    }
    setSaveProblem(null);
    editMark.mutate(
      {
        markId: editing.id,
        ...(commentChanged ? { comment } : {}),
        ...shapeEdit,
      },
      {
        onSuccess: (mark) => {
          closeEdit();
          setSavedId(mark.id);
          later(() => setSavedId((held) => (held === mark.id ? null : held)), SAVED_SHOWN_MS);
        },
        onError: (error) =>
          setSaveProblem(
            error.status === 409
              ? { kind: 'deleted', text: 'This mark was deleted while you were editing it.' }
              : { kind: 'failed', text: problemOf(error, 'Your edit is still here.') },
          ),
      },
    );
  };

  return {
    editing,
    saving: editMark.isPending,
    saveProblem,
    redraw,
    redrawOnPage:
      redraw === null || editing === null ? null : { ...redraw, frameId: editing.frameId },
    redrawHint:
      redraw === null || editing === null
        ? null
        : { tool: editing.shape.type, number: editing.number },
    savedId,
    undoing,
    rowProblems,
    startEdit: (mark) => {
      setEditing(mark);
      setRedraw(null);
      setSaveProblem(null);
      editMark.reset();
    },
    cancelEdit: closeEdit,
    save,
    startRedraw: () => {
      if (editing === null) return;
      setRedraw({ markId: editing.id, shape: null });
      onTool(editing.shape.type);
    },
    redrawn: (shape) => setRedraw((held) => (held === null ? null : { ...held, shape })),
    cancelRedraw,
    remove: (mark) => {
      setProblem(mark.id, null);
      deleteMark.mutate(mark.id, {
        onSuccess: () => {
          setUndoing((held) => new Map(held).set(mark.id, mark));
          later(
            () =>
              setUndoing((held) => {
                const next = new Map(held);
                next.delete(mark.id);
                return next;
              }),
            UNDO_SHOWN_MS,
          );
        },
        onError: (error) => setProblem(mark.id, problemOf(error, 'The mark is still there.')),
      });
    },
    undo: (markId) => {
      setProblem(markId, null);
      undeleteMark.mutate(markId, {
        onSuccess: () =>
          setUndoing((held) => {
            const next = new Map(held);
            next.delete(markId);
            return next;
          }),
        onError: (error) =>
          setProblem(
            markId,
            error.status === 409
              ? 'It is too late to put this mark back.'
              : problemOf(error, 'The mark is still deleted.'),
          ),
      });
    },
  };
};
