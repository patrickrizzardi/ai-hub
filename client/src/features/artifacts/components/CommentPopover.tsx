import type { KeyboardEvent, ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { MarkShape } from '../api/types';
import { shapeNames } from '../logic/marks';
import type { ElementReport } from './ArtifactFrame';
import { MarkBadge } from './Atoms';

/** The selector and text snippet the page reported, or why there are none. */
const found = (element: ElementReport | null): ReactElement => {
  if (element === null) {
    return <span>Looking for the element…</span>;
  }
  if (element.selector === null) {
    return <span>Nothing the page reported at this spot.</span>;
  }
  return (
    <>
      <code title={element.selector} className="truncate font-mono text-meta text-prose">
        {element.selector}
      </code>
      {element.snippet === null || element.snippet === '' ? null : (
        <code className="truncate font-mono text-meta text-prose">“{element.snippet}”</code>
      )}
    </>
  );
};

/** What the mark points at, as the page reported it. */
const PointsAt = ({ element }: { readonly element: ElementReport | null }): ReactElement => (
  <div className="grid gap-[3px] text-small text-dim">
    Points at
    {found(element)}
  </div>
);

interface CommentPopoverProps {
  readonly number: number;
  readonly shape: MarkShape['type'];
  readonly version: number;
  /** What the mark points at; null while the page is still asked. */
  readonly element: ElementReport | null;
  readonly saving: boolean;
  /** Why the last save failed, in words to show. */
  readonly problem: string | null;
  readonly onSave: (comment: string) => void;
  readonly onDiscard: () => void;
  readonly className?: string;
}

/**
 * The comment box of a just-drawn mark (docs/mockups/artifacts.html, "Commenting a new mark"). A
 * mark cannot exist without a comment: Escape, or Save on an empty box, drops the shape.
 * Ctrl+Enter saves.
 */
export const CommentPopover = ({
  number,
  shape,
  version,
  element,
  saving,
  problem,
  onSave,
  onDiscard,
  className,
}: CommentPopoverProps): ReactElement => {
  const [comment, setComment] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => box.current?.focus(), []);
  const save = (): void => {
    if (saving) {
      return;
    }
    if (comment.trim() === '') {
      onDiscard();
    } else {
      onSave(comment.trim());
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onDiscard();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save();
    }
  };
  return (
    <div
      role="dialog"
      aria-label={`Comment on mark ${number}`}
      className={cx(
        'z-[5] grid w-[320px] gap-2.5 rounded-control bg-surface-2 p-3 text-fg shadow-float ring-1 ring-line-strong ring-inset',
        className,
      )}
    >
      <div className="flex items-center gap-2 text-ui font-medium">
        <MarkBadge number={number} />
        New {shapeNames[shape].toLowerCase()}
        <span className="ml-auto text-small font-normal text-dim">on v{version}</span>
      </div>
      <textarea
        ref={box}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label={`Comment for mark ${number}`}
        className="min-h-[72px] w-full resize-none rounded-control border-0 bg-surface p-2.5 text-ui leading-[1.45] text-fg ring-1 ring-acc-edge outline-none ring-inset"
      />
      <PointsAt element={element} />
      {problem === null ? null : (
        <p role="alert" className="m-0 text-small text-crit">
          {problem}
        </p>
      )}
      <div className="flex items-center gap-2">
        <span className="mr-auto text-small text-dim">Ctrl+Enter saves</span>
        <Button variant="ghost" size="sm" onClick={onDiscard}>
          <Icon name="trash" size={13} />
          Discard
        </Button>
        <Button size="sm" onClick={save} aria-disabled={saving}>
          {saving ? 'Saving…' : 'Save mark'}
        </Button>
      </div>
    </div>
  );
};
