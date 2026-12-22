import type { ReactElement } from 'react';
import { useMemo, useRef, useState } from 'react';

import type { DiffLayout } from '@/components/ui/DiffRows';
import { DiffFrame, DiffGapRow, InlineDiffRow, SideDiffRow } from '@/components/ui/DiffRows';
import { Icon } from '@/components/ui/Icon';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { usePersistedChoice } from '@/lib/usePersistedChoice';

import type { DiffPiece, LineOp } from '../logic/lineDiff';
import { countChanges, diffLines, foldUnchanged, inlineRows, sideRows } from '../logic/lineDiff';
import { useKeepChangeInPlace } from '../useKeepChangeInPlace';
import { Section } from './DetailParts';

const inlineChange = { same: 'same', del: 'removed', add: 'added' } as const;

type LinesShown = 'changes' | 'full';

const linesShownStorageKey = 'hub.inbox.diffLines';
const linesShownChoices: ReadonlyArray<LinesShown> = ['changes', 'full'];

const changesOnlyTip =
  'Only the changed lines, with 3 lines around each. Your choice is remembered in this browser.';

const anchorOf = (oldNo: number | null, newNo: number | null): string => `${oldNo}-${newNo}`;

interface TextDiffProps {
  readonly label: string;
  readonly before: string;
  readonly after: string;
  readonly layout: DiffLayout;
  readonly onLayoutChange: (layout: DiffLayout) => void;
}

const LinesOfPiece = ({
  ops,
  revealed,
  layout,
}: {
  readonly ops: ReadonlyArray<LineOp>;
  readonly revealed: boolean;
  readonly layout: DiffLayout;
}): ReactElement => (
  <>
    {layout === 'side'
      ? sideRows(ops).map((row, index) => (
          <SideDiffRow
            key={index}
            change={row.change}
            revealed={revealed}
            anchor={
              row.change === 'changed'
                ? anchorOf(row.old?.oldNo ?? null, row.next?.newNo ?? null)
                : undefined
            }
            old={
              row.old === null
                ? null
                : { no: row.old.oldNo, text: row.old.text, words: row.words?.before ?? null }
            }
            next={
              row.next === null
                ? null
                : { no: row.next.newNo, text: row.next.text, words: row.words?.after ?? null }
            }
          />
        ))
      : inlineRows(ops).map((op, index) => (
          <InlineDiffRow
            key={index}
            change={inlineChange[op.type]}
            revealed={revealed}
            anchor={op.type === 'same' ? undefined : anchorOf(op.oldNo, op.newNo)}
            oldNo={op.oldNo}
            newNo={op.newNo}
            text={op.text}
            words={op.words}
          />
        ))}
  </>
);

const wholeFile = (ops: ReadonlyArray<LineOp>): Array<DiffPiece> => [
  { kind: 'lines', ops, revealed: false },
];

export const TextDiff = ({
  label,
  before,
  after,
  layout,
  onLayoutChange,
}: TextDiffProps): ReactElement => {
  const ops = useMemo(() => diffLines(before, after), [before, after]);
  const { added, removed } = countChanges(ops);
  const [linesShown, setLinesShown] = usePersistedChoice<LinesShown>(
    linesShownStorageKey,
    linesShownChoices,
    () => 'changes',
  );
  const [openGaps, setOpenGaps] = useState<ReadonlySet<number>>(() => new Set());
  const frameRef = useRef<HTMLDivElement>(null);
  const { remember } = useKeepChangeInPlace(frameRef);
  const pieces = useMemo(
    () => (linesShown === 'changes' ? foldUnchanged(ops, openGaps) : wholeFile(ops)),
    [ops, linesShown, openGaps],
  );
  const everyLineChanged = linesShown === 'changes' && ops.every((op) => op.type !== 'same');
  const chooseLinesShown = (next: LinesShown): void => {
    remember();
    setOpenGaps(new Set());
    setLinesShown(next);
  };
  const toggleGap = (firstNo: number): void =>
    setOpenGaps((held) => {
      const next = new Set(held);
      if (!next.delete(firstNo)) {
        next.add(firstNo);
      }
      return next;
    });
  return (
    <div className="@container/diff min-w-0">
      <Section
        title={label}
        label={`${label} changes`}
        aside={
          <>
            <span className="font-mono text-meta">
              {added > 0 ? <span className="text-ok">+{added}</span> : null}
              {added > 0 && removed > 0 ? ' ' : null}
              {removed > 0 ? <span className="text-crit">−{removed}</span> : null}
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2 @max-[520px]/diff:ml-0 @max-[520px]/diff:w-full [&>div]:@max-[520px]/diff:flex-1 [&>div]:@max-[520px]/diff:flex-nowrap [&>div>button]:@max-[520px]/diff:min-h-11 [&>div>button]:@max-[520px]/diff:flex-1 [&>div>button]:@max-[520px]/diff:px-0">
              <SegmentedControl
                aria-label="Lines shown"
                framed
                value={linesShown}
                onValueChange={chooseLinesShown}
                segments={[
                  { value: 'changes', label: 'Changes only', tip: changesOnlyTip },
                  { value: 'full', label: 'Full file' },
                ]}
              />
              <SegmentedControl
                aria-label="Diff layout"
                framed
                value={layout}
                onValueChange={onLayoutChange}
                segments={[
                  { value: 'side', label: 'Side by side' },
                  { value: 'inline', label: 'Inline' },
                ]}
              />
            </div>
          </>
        }
      >
        {everyLineChanged && ops.length > 0 ? (
          <p className="m-0 flex items-center gap-2 text-label text-dim">
            <Icon name="info" size={14} />
            <span>Every line changed, so the whole text shows.</span>
          </p>
        ) : null}
        <DiffFrame ref={frameRef} label={label} layout={layout}>
          {pieces.map((piece) =>
            piece.kind === 'gap' ? (
              <DiffGapRow
                key={`gap-${piece.gap.firstNo}`}
                layout={layout}
                open={piece.open}
                count={piece.gap.count}
                firstNo={piece.gap.firstNo}
                lastNo={piece.gap.lastNo}
                onToggle={() => toggleGap(piece.gap.firstNo)}
              />
            ) : (
              <LinesOfPiece
                key={`lines-${piece.ops[0]?.oldNo ?? 'n'}-${piece.ops[0]?.newNo ?? 'n'}-${piece.revealed}`}
                ops={piece.ops}
                revealed={piece.revealed}
                layout={layout}
              />
            ),
          )}
        </DiffFrame>
      </Section>
    </div>
  );
};
