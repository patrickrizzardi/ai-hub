import type { ReactElement } from 'react';
import { useMemo } from 'react';

import type { DiffLayout } from '@/components/ui/DiffRows';
import { DiffFrame, InlineDiffRow, SideDiffRow } from '@/components/ui/DiffRows';
import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { countChanges, diffLines, inlineRows, sideRows } from '../logic/lineDiff';
import { Section } from './DetailParts';

/** A line op's type, as the inline row names it. */
const inlineChange = { same: 'same', del: 'removed', add: 'added' } as const;

interface TextDiffProps {
  /** What the text is: "Definition" or "Content". */
  readonly label: string;
  readonly before: string;
  readonly after: string;
  readonly layout: DiffLayout;
  readonly onLayoutChange: (layout: DiffLayout) => void;
}

/** The long text of a request as a line diff, side by side or inline, with the line counts. */
export const TextDiff = ({
  label,
  before,
  after,
  layout,
  onLayoutChange,
}: TextDiffProps): ReactElement => {
  const ops = useMemo(() => diffLines(before, after), [before, after]);
  const { added, removed } = countChanges(ops);
  return (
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
          <SegmentedControl
            aria-label="Diff layout"
            framed
            className="ml-auto"
            value={layout}
            onValueChange={onLayoutChange}
            segments={[
              { value: 'side', label: 'Side by side' },
              { value: 'inline', label: 'Inline' },
            ]}
          />
        </>
      }
    >
      <DiffFrame label={label} layout={layout}>
        {layout === 'side'
          ? sideRows(ops).map((row, index) => (
              <SideDiffRow
                // the rows never reorder: they are a fixed reading of two texts
                key={index}
                change={row.change}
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
                oldNo={op.oldNo}
                newNo={op.newNo}
                text={op.text}
                words={op.words}
              />
            ))}
      </DiffFrame>
    </Section>
  );
};
