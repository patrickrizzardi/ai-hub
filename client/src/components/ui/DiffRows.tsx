import type { ReactElement, ReactNode, Ref } from 'react';

import { cx } from '@/lib/cx';

import { Icon } from './Icon';
import type { MarkedSegment } from './WordMarks';
import { WordMarks } from './WordMarks';

/*
 * The text diff's rows, as the approved Inbox mockup draws them: two layouts of the same lines. Side
 * by side puts the old text on the left and the new on the right, with a hatched gap where a side
 * has no line; inline stacks them, removed lines red with a "−", added lines green with a "+".
 * Colour is never the only signal: a changed cell also says "Removed:" or "Added:" to a screen
 * reader. A removed line and the line that replaced it can carry the words that changed between
 * them (`words`), brighter than the line's tint (WordMarks.tsx). Rows go inside a DiffFrame.
 */

export type DiffLayout = 'side' | 'inline';

const lineNumber = 'text-right pr-2.5 text-dim select-none';
const lineText = 'min-w-0 px-2 [overflow-wrap:anywhere] whitespace-pre-wrap';

/** An empty line still needs a space to keep its height under `pre-wrap`. */
const shown = (text: string): string => (text === '' ? ' ' : text);

interface DiffFrameProps {
  /** What the text is, such as "Definition": it names the region and the table. */
  readonly label: string;
  readonly layout: DiffLayout;
  readonly children: ReactNode;
  readonly ref?: Ref<HTMLDivElement>;
}

/** The scrolling, focusable frame around a diff's rows. Side by side keeps a width it scrolls to. */
export const DiffFrame = ({ label, layout, children, ref }: DiffFrameProps): ReactElement => (
  <div
    ref={ref}
    role="region"
    aria-label={`${label} diff, scrollable`}
    tabIndex={0}
    className="relative overflow-auto rounded-control bg-bg ring-1 ring-line ring-inset"
  >
    <div
      role="table"
      aria-label={layout === 'side' ? 'Side by side diff' : 'Inline diff'}
      className={cx('font-mono text-label leading-[1.65]', layout === 'side' && 'min-w-[640px]')}
    >
      {children}
    </div>
  </div>
);

/** One side of a changed row: a line, or nothing where the other side has one. */
interface SideLine {
  readonly no: number | null;
  readonly text: string;
  /** The line split into changed and kept words; absent or null shows it whole. */
  readonly words?: ReadonlyArray<MarkedSegment> | null;
}

/** A line's text: its words, marked, when it has them, else the whole line. */
const textOf = (
  text: string,
  words: ReadonlyArray<MarkedSegment> | null | undefined,
  side: 'removed' | 'added',
): ReactNode =>
  words === null || words === undefined ? shown(text) : <WordMarks segments={words} side={side} />;

interface SideDiffRowProps {
  /** The old side's line; null where the new side added a line. */
  readonly old: SideLine | null;
  /** The new side's line; null where the old side lost one. */
  readonly next: SideLine | null;
  /** `same` is a line both sides share; `changed` tints the old side red and the new green. */
  readonly change: 'same' | 'changed';
  readonly revealed?: boolean;
  readonly anchor?: string | undefined;
}

const revealedTint = 'bg-white/[0.015] text-prose';

const hatched =
  '[background:repeating-linear-gradient(135deg,transparent_0_6px,rgb(255_255_255/0.02)_6px_12px)]';

/** One row of the side by side layout. */
export const SideDiffRow = ({
  old,
  next,
  change,
  revealed = false,
  anchor,
}: SideDiffRowProps): ReactElement => {
  const changed = change === 'changed';
  return (
    <div
      role="row"
      data-anchor={anchor}
      className={cx(
        'grid grid-cols-[44px_minmax(0,1fr)_44px_minmax(0,1fr)]',
        revealed && revealedTint,
      )}
    >
      <span aria-hidden="true" className={lineNumber}>
        {old?.no}
      </span>
      <span
        role="cell"
        className={cx(
          lineText,
          'border-r border-line-solid',
          changed && (old === null ? hatched : 'bg-crit-soft'),
        )}
      >
        {changed && old !== null ? <span className="sr-only">Removed: </span> : null}
        {old === null ? null : textOf(old.text, changed ? old.words : null, 'removed')}
      </span>
      <span aria-hidden="true" className={lineNumber}>
        {next?.no}
      </span>
      <span
        role="cell"
        className={cx(lineText, changed && (next === null ? hatched : 'bg-ok-soft'))}
      >
        {changed && next !== null ? <span className="sr-only">Added: </span> : null}
        {next === null ? null : textOf(next.text, changed ? next.words : null, 'added')}
      </span>
    </div>
  );
};

interface InlineDiffRowProps {
  /** The line's number in the old text; null for an added line. */
  readonly oldNo: number | null;
  /** The line's number in the new text; null for a removed line. */
  readonly newNo: number | null;
  readonly change: 'same' | 'removed' | 'added';
  readonly text: string;
  /** A changed line split into changed and kept words; absent or null shows it whole. */
  readonly words?: ReadonlyArray<MarkedSegment> | null;
  readonly revealed?: boolean;
  readonly anchor?: string | undefined;
}

const inlineTints = {
  same: { row: '', signColor: 'text-dim', sign: ' ', word: '' },
  removed: { row: 'bg-crit-soft', signColor: 'text-crit', sign: '−', word: 'Removed: ' },
  added: { row: 'bg-ok-soft', signColor: 'text-ok', sign: '+', word: 'Added: ' },
} as const;

/** One row of the inline layout. */
export const InlineDiffRow = ({
  oldNo,
  newNo,
  change,
  text,
  words,
  revealed = false,
  anchor,
}: InlineDiffRowProps): ReactElement => {
  const tint = inlineTints[change];
  return (
    <div
      role="row"
      data-anchor={anchor}
      className={cx(
        'grid grid-cols-[44px_44px_18px_minmax(0,1fr)]',
        tint.row,
        revealed && revealedTint,
      )}
    >
      <span aria-hidden="true" className={lineNumber}>
        {oldNo}
      </span>
      <span aria-hidden="true" className={lineNumber}>
        {newNo}
      </span>
      <span aria-hidden="true" className={cx('text-center select-none', tint.signColor)}>
        {tint.sign}
      </span>
      <span role="cell" className={lineText}>
        {tint.word === '' ? null : <span className="sr-only">{tint.word}</span>}
        {change === 'same' ? shown(text) : textOf(text, words, change)}
      </span>
    </div>
  );
};

interface DiffGapRowProps {
  readonly layout: DiffLayout;
  readonly open: boolean;
  readonly count: number;
  readonly firstNo: number;
  readonly lastNo: number;
  readonly onToggle: () => void;
}

export const DiffGapRow = ({
  layout,
  open,
  count,
  firstNo,
  lastNo,
  onToggle,
}: DiffGapRowProps): ReactElement => (
  <div role="row">
    <div role="cell">
      <button
        type="button"
        aria-expanded={open}
        aria-label={
          open
            ? `Hide unchanged lines ${firstNo} to ${lastNo}`
            : `Show ${count} unchanged lines, ${firstNo} to ${lastNo}`
        }
        onClick={onToggle}
        className={cx(
          'grid w-full cursor-pointer items-center border-0 p-0 text-left font-sans text-label text-dim',
          'transition-colors duration-[80ms] ease-out motion-reduce:transition-none',
          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc',
          'min-h-7 @max-[520px]/diff:min-h-11',
          layout === 'side' ? 'grid-cols-[44px_minmax(0,1fr)]' : 'grid-cols-[106px_minmax(0,1fr)]',
          open
            ? 'border-y [border-bottom-style:dashed] border-t-line border-b-line-strong bg-bg'
            : 'border-y border-line bg-surface hover:bg-hover hover:[&_b]:text-fg',
        )}
      >
        <span aria-hidden="true" className="flex justify-end pr-2.5">
          <Icon name={open ? 'fold' : 'unfold'} size={14} strokeWidth={2.2} />
        </span>
        <span aria-hidden="true" className="flex flex-wrap items-baseline gap-x-2.5 px-2">
          <b className={cx('font-medium', open ? 'text-dim' : 'text-acc')}>
            {open ? `Hide lines ${firstNo}–${lastNo}` : `Show ${count} unchanged lines`}
          </b>
          <span className="font-mono text-meta">
            {open ? `${count} unchanged` : `${firstNo}–${lastNo}`}
          </span>
        </span>
      </button>
    </div>
  </div>
);

/*
 * A diff typed as text (a ```diff block in a message) has no line numbers to trust, so its rows
 * carry only the sign gutter. It shares the inline layout's tints and signs; the hunk header gets
 * its own band and the file headers dim text.
 */
export type PlainDiffChange = 'same' | 'removed' | 'added' | 'hunk' | 'file';

const plainTints = {
  same: { row: '', text: '', sign: '', signColor: '', word: '' },
  removed: { ...inlineTints.removed, text: '' },
  added: { ...inlineTints.added, text: '' },
  hunk: { row: 'bg-surface', text: 'text-dim', sign: '', signColor: '', word: '' },
  file: { row: '', text: 'text-dim', sign: '', signColor: '', word: '' },
} as const;

/** One row of a diff with no line numbers: a sign gutter and the line. */
export const PlainDiffRow = ({
  change,
  text,
}: {
  readonly change: PlainDiffChange;
  /** The line without its leading sign. */
  readonly text: string;
}): ReactElement => {
  const tint = plainTints[change];
  return (
    <div role="row" className={cx('grid grid-cols-[18px_minmax(0,1fr)]', tint.row)}>
      <span aria-hidden="true" className={cx('text-center select-none', tint.signColor)}>
        {tint.sign}
      </span>
      <span
        role="cell"
        className={cx('pr-3.5 pl-0.5 [overflow-wrap:anywhere] whitespace-pre-wrap', tint.text)}
      >
        {tint.word === '' ? null : <span className="sr-only">{tint.word}</span>}
        {shown(text)}
      </span>
    </div>
  );
};
