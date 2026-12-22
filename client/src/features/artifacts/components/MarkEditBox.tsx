import type { KeyboardEvent, ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { useAfterDelay } from '@/lib/useAfterDelay';

import type { ArtifactMark } from '../api/types';
import { isGuest, isOutside, shapeNames } from '../logic/marks';
import { MarkBadge } from './Atoms';
import type { MarkEditing } from '../useMarkEditing';

const SPINNER_AFTER_MS = 1_000;

const shapeLineOf = (
  mark: ArtifactMark,
  redraw: MarkEditing['redraw'],
): { readonly words: string; readonly link: string | null } => {
  const tool = shapeNames[mark.shape.type].toLowerCase();
  if (redraw === null) {
    return { words: `${shapeNames[mark.shape.type]} on the page, unchanged.`, link: 'Redraw it' };
  }
  if (redraw.shape === null) {
    return {
      words: `Redrawing: draw the new ${tool} on the page. Esc keeps the old one.`,
      link: null,
    };
  }
  return { words: `New ${tool} drawn. The grey one goes when you save.`, link: 'Draw again' };
};

const ShapeLine = ({
  mark,
  editing,
}: {
  readonly mark: ArtifactMark;
  readonly editing: MarkEditing;
}): ReactElement => {
  const { words, link } = shapeLineOf(mark, editing.redraw);
  return (
    <div className="flex flex-wrap items-center gap-2 text-small text-dim">
      <Icon name={mark.shape.type} size={13} />
      <span>{words}</span>
      {link === null ? null : (
        <button
          type="button"
          onClick={editing.startRedraw}
          className="min-h-6 cursor-pointer border-0 bg-transparent p-0 text-small text-acc underline decoration-acc/40 underline-offset-[3px] hover:decoration-acc"
        >
          {link}
        </button>
      )}
    </div>
  );
};

const OutsideNote = ({ mark }: { readonly mark: ArtifactMark }): ReactElement => (
  <div className="flex items-start gap-2 rounded-control bg-surface px-2.5 py-2 text-small text-prose ring-1 ring-line ring-inset">
    <Icon name="userPlus" size={13} className="mt-px flex-none text-mark-ext" />
    <span className="break-words">
      {isGuest(mark)
        ? `A guest who typed the name ${mark.authorName} wrote this.`
        : `${mark.authorEmail} wrote this.`}{' '}
      Everyone on the link sees your edit, labelled “Edited by Owner”.
    </span>
  </div>
);

const Problem = ({
  problem,
  comment,
  onRetry,
}: {
  readonly problem: NonNullable<MarkEditing['saveProblem']>;
  readonly comment: string;
  readonly onRetry: () => void;
}): ReactElement => (
  <div
    role="alert"
    className="flex flex-wrap items-center gap-2 rounded-control bg-crit-wash px-2.5 py-2 text-label text-prose ring-1 ring-crit-edge ring-inset"
  >
    <Icon name="warn" size={14} className="flex-none text-crit" />
    <span className="min-w-[160px] flex-1">
      <b className="font-semibold text-crit">
        {problem.kind === 'deleted' ? 'Can’t save.' : 'Not saved.'}
      </b>{' '}
      {problem.kind === 'deleted'
        ? `${problem.text} Copy your text to add it as a new mark.`
        : problem.text}
    </span>
    {problem.kind === 'deleted' ? (
      <CopyButton text={comment} look="box" variant="secondary" size="sm" icon label="Copy text" />
    ) : (
      <Button variant="secondary" size="sm" onClick={onRetry}>
        Try again
      </Button>
    )}
  </div>
);

export const MarkEditBox = ({
  mark,
  editing,
}: {
  readonly mark: ArtifactMark;
  readonly editing: MarkEditing;
}): ReactElement => {
  const [comment, setComment] = useState(mark.comment);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  const spinning = useAfterDelay(editing.saving, SPINNER_AFTER_MS);
  const save = (): void => {
    if (!editing.saving) editing.save(comment.trim());
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      editing.cancelEdit();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  };
  return (
    <div className="grid min-w-0 grid-cols-[24px_minmax(0,1fr)] gap-x-2.5 gap-y-2 border-b border-line bg-hover px-3.5 py-2.5 [&>:not(:first-child):not(:nth-child(2))]:col-span-full">
      <MarkBadge number={mark.number} outside={isOutside(mark)} />
      <span className="self-center text-small text-dim">
        Editing{' '}
        {isOutside(mark) ? 'an outside mark' : `your ${shapeNames[mark.shape.type].toLowerCase()}`}
      </span>
      <textarea
        ref={box}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label={`Comment for mark ${mark.number}`}
        className="min-h-[72px] w-full resize-y rounded-control border-0 bg-surface p-2.5 text-ui leading-[1.45] text-fg ring-1 ring-acc outline-none ring-inset"
      />
      <ShapeLine mark={mark} editing={editing} />
      {isOutside(mark) ? <OutsideNote mark={mark} /> : null}
      {editing.saveProblem === null ? null : (
        <Problem problem={editing.saveProblem} comment={comment} onRetry={save} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-small text-dim">Ctrl+Enter saves · Esc cancels</span>
        <Button variant="ghost" size="sm" onClick={editing.cancelEdit}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} aria-disabled={editing.saving}>
          {editing.saving && spinning ? <Spinner size={13} label="Saving" /> : null}
          {editing.saving && spinning ? 'Saving…' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
};
