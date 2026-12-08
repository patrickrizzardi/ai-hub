import { useCallback, useState } from 'react';

import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { describeFailure } from '@/lib/failure';
import type { EditorState } from '@shared/validation/Editor';

import { useRestartEditor } from './api/queries';
import type { Restart, RestartKind } from './logic/restart';
import { gaveUp, stillRestarting } from './logic/restart';

export interface EditorRestarts {
  /** The restarts VS Code has not come back from, oldest first. */
  readonly waiting: ReadonlyArray<Restart>;
  /** The newest waiting restart, whose note the Editor shows; undefined when none waits. */
  readonly current: Restart | undefined;
  /** No answer within the give-up time: the Editor says VS Code did not come back. */
  readonly gaveUp: boolean;
  /** The hub refused the last restart, in its own words; null when it did not. */
  readonly refusal: string | null;
  /** Unlock, Lock or Attach: tells the hub and starts the note and the clock. */
  readonly begin: (kind: RestartKind, worktreeId: number | null) => void;
  /** "Start VS Code again": the clock starts over and the editor is opened again. */
  readonly startAgain: (reopen: () => void) => void;
  readonly dismissRefusal: () => void;
}

/**
 * The owner's restarts of the project's VS Code (docs/editor.md, "Unlocking and locking"), from the
 * press to VS Code coming back. The list is the component's own state: nothing on the hub says an
 * owner asked, only that the editor is starting again. A restart the hub refuses leaves the list and
 * its words are kept in `refusal`.
 */
export const useEditorRestarts = (
  projectId: number,
  editorState: EditorState | undefined,
): EditorRestarts => {
  const restart = useRestartEditor(projectId);
  const [restarts, setRestarts] = useState<ReadonlyArray<Restart>>([]);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [nextId, setNextId] = useState(1);
  const now = useNow();
  const waiting = stillRestarting(restarts, editorState);
  const begin = useCallback(
    (kind: RestartKind, worktreeId: number | null): void => {
      const id = nextId;
      setNextId(id + 1);
      setRefusal(null);
      setRestarts((held) => [
        ...held,
        { id, kind, worktreeId, startedAt: Date.now(), answered: false },
      ]);
      // mutateAsync, not mutate: a second press while the first waits must still settle the first
      inBackground(
        restart
          .mutateAsync({ kind, worktreeId })
          .then(() => {
            setRestarts((held) =>
              held.map((item) => (item.id === id ? { ...item, answered: true } : item)),
            );
          })
          .catch((error: unknown) => {
            setRestarts((held) => held.filter((item) => item.id !== id));
            setRefusal(describeFailure(error).message);
          }),
      );
    },
    [nextId, restart],
  );
  return {
    waiting,
    current: waiting.at(-1),
    gaveUp: gaveUp(waiting, now),
    refusal,
    begin,
    startAgain: (reopen) => {
      setRestarts((held) => held.map((item) => ({ ...item, startedAt: Date.now() })));
      reopen();
    },
    dismissRefusal: () => setRefusal(null),
  };
};
