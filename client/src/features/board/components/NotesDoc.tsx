import type { TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Markdown } from '@/components/ui/Markdown';

import { addedLines } from '../logic/model';
import type { CardActions } from '../useCardActions';
import type { CardDrafts, NotesDraft } from '../useCardDrafts';
import { SectionLabel } from './Atoms';
import type { BoardData } from './BoardContext';
import { Alert } from './Controls';
import { Failure } from './Failure';

const editorClass =
  'min-h-60 w-full resize-y rounded-control border-0 bg-bg px-3 py-2.5 font-mono text-label leading-[1.6] text-fg shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-acc)_55%,transparent)] outline-none';

/** Their version of the notes, with the lines they added marked. */
const TheirNotes = ({
  task,
  base,
}: {
  readonly task: TaskView;
  readonly base: string;
}): ReactElement => {
  const added = new Set(addedLines(base, task.notes));
  return (
    <div className="grid gap-2">
      <SectionLabel aside={<span className="text-ok">new lines marked</span>}>
        Their version
      </SectionLabel>
      <div className="grid gap-2 rounded-control bg-surface-2 px-3 py-2.5 text-ui leading-[1.55] ring-1 ring-line-strong ring-inset">
        {task.notes.split('\n').map((line, index) => (
          <p
            // a line's place in the notes is its identity: two lines can read the same
            // oxlint-disable-next-line react/no-array-index-key
            key={`${index}:${line}`}
            className={added.has(line.trimEnd()) ? 'm-0 rounded-[2px] bg-ok-soft' : 'm-0'}
          >
            {line === '' ? ' ' : line}
          </p>
        ))}
      </div>
    </div>
  );
};

/**
 * The card's notes: a markdown page the owner edits in place. A save carries the version editing
 * began on, so when an agent saved the notes meanwhile the hub refuses it; the draft is kept, the
 * other version is one click away, and the owner chooses which wins. Nothing is overwritten unseen.
 * The draft lives with the page, per card, so it is still here after another card was opened.
 */
export const NotesDoc = ({
  task,
  data,
  drafts,
  actions,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly drafts: CardDrafts;
  readonly actions: CardActions;
}): ReactElement => {
  const draft = drafts.notes(task.id);
  const setDraft = (next: NotesDraft | null): void => {
    if (next === null) {
      // a discarded draft takes its refusal with it
      actions.clearFailureAt('notes');
    }
    drafts.setNotes(task.id, next);
  };
  const [showTheirs, setShowTheirs] = useState(true);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const editing = draft !== null;
  const changedUnder = draft !== null && task.notes !== draft.baseNotes;
  useEffect(() => {
    // a draft opens at its first line, not at the caret autofocus left at its end; so does the
    // draft beside a conflict notice, unless the owner is typing in it
    const box = editorRef.current;
    if (box !== null && (!changedUnder || document.activeElement !== box)) {
      box.scrollTop = 0;
      if (!changedUnder) {
        box.setSelectionRange(0, 0);
      }
    }
  }, [editing, changedUnder]);
  const start = (): void => {
    setShowTheirs(true);
    actions.clearFailureAt('notes');
    setDraft({ text: task.notes, base: task.version, baseNotes: task.notes });
  };

  const save = async (): Promise<void> => {
    if (draft === null) {
      return;
    }
    // other writes to the card are not a conflict: only the notes changing under the draft is
    const base = task.notes === draft.baseNotes ? task.version : draft.base;
    // a refused save leaves the draft where it is; the card on the board is now the other writer's
    if (await actions.patch('notes', { notes: draft.text }, base)) {
      setDraft(null);
    }
  };
  const saveOver = async (): Promise<void> => {
    if (draft !== null && (await actions.patch('notes', { notes: draft.text }, task.version))) {
      setDraft(null);
    }
  };

  if (draft === null) {
    if (task.notes === '') {
      return (
        <div className="grid gap-2">
          <SectionLabel>Notes</SectionLabel>
          <button
            type="button"
            onClick={start}
            className="-mx-3 w-[calc(100%+24px)] rounded-control px-3 py-2.5 text-left text-label text-faint hover:bg-surface-2"
          >
            No notes yet. Click to add some.
          </button>
        </div>
      );
    }
    return (
      <div className="grid gap-2">
        <SectionLabel
          aside={
            <button
              type="button"
              onClick={start}
              className="rounded-control px-1 py-0.5 font-sans text-small font-medium tracking-normal text-dim normal-case hover:text-fg"
            >
              Edit
            </button>
          }
        >
          Notes
        </SectionLabel>
        <div
          title="Click to edit"
          onClick={(event) => {
            if (!(event.target instanceof Element && event.target.closest('a') !== null)) {
              start();
            }
          }}
          className="-mx-3 cursor-text rounded-control px-3 py-2.5 hover:bg-surface-2 [&_div]:gap-2 [&_div]:text-[13px] [&_div]:leading-[1.55] [&_h1]:text-[13.5px] [&_h2]:text-[13.5px] [&_h3]:text-[13.5px]"
        >
          <Markdown source={task.notes} size="bubble" />
        </div>
      </div>
    );
  }

  // the notes on the card differ from the ones editing began on: someone else saved them
  const conflict = task.notes === draft.baseNotes ? null : { showTheirs };
  return (
    <div className="grid gap-2">
      <SectionLabel aside={<span>markdown</span>}>Notes · editing</SectionLabel>
      {conflict === null ? null : (
        <Alert
          tone="warn"
          icon={<Icon name="warn" size={15} />}
          actions={
            <>
              <Button size="sm" variant="secondary" onClick={() => setShowTheirs(!showTheirs)}>
                {conflict.showTheirs ? 'Hide their version' : 'Show their version'}
              </Button>
              <Button
                size="sm"
                variant="warn"
                disabled={actions.busy}
                onClick={() => void saveOver()}
              >
                Save mine over theirs
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                Discard my draft
              </Button>
            </>
          }
        >
          <b className="font-semibold">These notes changed while you were editing.</b> Nothing was
          overwritten. Your draft is below, and their version is{' '}
          {conflict.showTheirs ? 'under it' : 'one click away'}.
        </Alert>
      )}
      <textarea
        ref={editorRef}
        aria-label="Card notes"
        value={draft.text}
        autoFocus
        onChange={(event) => setDraft({ ...draft, text: event.target.value })}
        className={editorClass}
      />
      {conflict !== null && actions.failureAt('notes')?.kind === 'stale' ? null : (
        // the conflict box above already says the notes changed
        <Failure scope="notes" task={task} data={data} actions={actions} />
      )}
      {conflict?.showTheirs === true ? <TheirNotes task={task} base={draft.baseNotes} /> : null}
      {conflict === null ? (
        <div className="flex items-center gap-2">
          <span className="mr-auto text-meta text-faint">
            Saves with the version you started from.
          </span>
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            Cancel
          </Button>
          <Button size="sm" disabled={actions.busy} onClick={() => void save()}>
            Save
          </Button>
        </div>
      ) : null}
    </div>
  );
};
