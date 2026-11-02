import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import type { DiffLayout } from '@/components/ui/DiffRows';
import { DiffFrame, InlineDiffRow, SideDiffRow } from '@/components/ui/DiffRows';
import { FieldHeadRow, FieldNone, FieldRow, FieldTable } from '@/components/ui/FieldTable';
import { KindTag } from '@/components/ui/KindTag';
import { LineNote } from '@/components/ui/LineNote';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ToolChip } from '@/components/ui/ToolChip';

const Section = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <section className="grid gap-3 border-b border-line-solid pb-6">
    <h2 className="m-0 text-label font-medium text-dim">{title}</h2>
    {children}
  </section>
);

const Row = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex flex-wrap items-center gap-3">{children}</div>
);

/** A line edited word by word: the words it gained marked (wordDiff's reading of the pair). */
const editedBefore = [{ text: 'Report findings only.', changed: false }];
const editedAfter = [
  { text: 'Report findings only', changed: false },
  { text: ', most serious first', changed: true },
  { text: '.', changed: false },
];

/**
 * One diff, as a handful of lines: a shared one, a replaced one (unrelated, so no words marked), an
 * added one, and one edited word by word.
 */
const sideRows = (
  <>
    <SideDiffRow
      change="same"
      old={{ no: 1, text: 'You review documentation for accuracy.' }}
      next={{ no: 1, text: 'You review documentation for accuracy.' }}
    />
    <SideDiffRow
      change="changed"
      old={{ no: 2, text: "Search the web when a claim depends on a library's behaviour." }}
      next={{ no: 2, text: "Run the repo's link checker with Bash and report every broken link." }}
    />
    <SideDiffRow change="changed" old={null} next={{ no: 3, text: 'Do not search the web.' }} />
    <SideDiffRow
      change="changed"
      old={{ no: 3, text: 'Report findings only.', words: editedBefore }}
      next={{ no: 4, text: 'Report findings only, most serious first.', words: editedAfter }}
    />
  </>
);

const inlineRows = (
  <>
    <InlineDiffRow
      change="same"
      oldNo={1}
      newNo={1}
      text="You review documentation for accuracy."
    />
    <InlineDiffRow
      change="removed"
      oldNo={2}
      newNo={null}
      text="Search the web when a claim depends on a library's behaviour."
    />
    <InlineDiffRow
      change="added"
      oldNo={null}
      newNo={2}
      text="Run the repo's link checker with Bash and report every broken link."
    />
    <InlineDiffRow
      change="removed"
      oldNo={3}
      newNo={null}
      text="Report findings only."
      words={editedBefore}
    />
    <InlineDiffRow
      change="added"
      oldNo={null}
      newNo={3}
      text="Report findings only, most serious first."
      words={editedAfter}
    />
  </>
);

const DiffSection = (): ReactElement => {
  const [layout, setLayout] = useState<DiffLayout>('side');
  return (
    <Section title="Diff rows (side by side and inline), an edited line's changed words, and a line note">
      <SegmentedControl
        aria-label="Diff layout"
        framed
        value={layout}
        onValueChange={setLayout}
        segments={[
          { value: 'side', label: 'Side by side' },
          { value: 'inline', label: 'Inline' },
        ]}
      />
      <DiffFrame label="Definition" layout={layout}>
        {layout === 'side' ? sideRows : inlineRows}
        <LineNote who="You · note for executor" layout={layout}>
          Could this reuse <code>appendDelta</code> instead of a second copy?
        </LineNote>
      </DiffFrame>
    </Section>
  );
};

/** The inbox's atoms: the kind tag, the tool chips with their markers, the changed-fields table, the diff. */
export const InboxAtomsSections = (): ReactElement => (
  <>
    <Section title="Inbox kind tag">
      <Row>
        <KindTag kind="change" />
        <KindTag kind="review" />
      </Row>
    </Section>
    <Section title="Tool chips: plain, added (+), removed (−), mono">
      <Row>
        <ToolChip>Read</ToolChip>
        <ToolChip mark="add">Bash</ToolChip>
        <ToolChip mark="del">WebSearch</ToolChip>
        <ToolChip mono>server/**/*.test.ts</ToolChip>
      </Row>
    </Section>
    <Section title="Changed fields table (before, after) and the two-column table for a new item">
      <FieldTable aria-label="Changed fields">
        <FieldHeadRow />
        <FieldRow
          label="Description"
          before="Checks documentation against the code it describes"
          after="Checks documentation against the code it describes and runs the repo's link checker"
        />
        <FieldRow
          label="Tools"
          before={
            <>
              <ToolChip>Read</ToolChip>
              <ToolChip mark="del">WebSearch</ToolChip>
            </>
          }
          after={
            <>
              <ToolChip>Read</ToolChip>
              <ToolChip mark="add">Bash</ToolChip>
            </>
          }
        />
        <FieldRow
          label="Globs"
          before={<FieldNone />}
          after={<ToolChip mono>**/*.test.ts</ToolChip>}
        />
      </FieldTable>
      <FieldTable aria-label="New runbook">
        <FieldRow label="Name" after="Close out a plan" />
        <FieldRow
          label="Roles"
          after={
            <>
              <ToolChip mark="add">planner</ToolChip>
              <ToolChip mark="add">conductor</ToolChip>
            </>
          }
        />
      </FieldTable>
      <FieldTable aria-label="New role">
        <FieldRow label="Name" after="Code reviewers" />
      </FieldTable>
    </Section>
    <DiffSection />
  </>
);
