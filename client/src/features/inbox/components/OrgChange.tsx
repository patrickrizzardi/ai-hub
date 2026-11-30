import { editSentence, orgEffectOf } from '@shared/utils/orgEdits';
import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';

import { FieldHeadRow, FieldNone, FieldRow, FieldTable } from '@/components/ui/FieldTable';
import { ToolChip } from '@/components/ui/ToolChip';

import { useAgents } from '../../library/api/queries';
import type { ListEntry } from '../logic/changedFields';
import type { AgentName } from '../logic/orgChange';
import { chartRows, effectLines, widenedText } from '../logic/orgChange';
import { WidenedBox } from './ChangeFields';
import { Section } from './DetailParts';

type OrgDetail = Extract<LibraryChangeDetail, { kind: 'org' }>;

const EMPTY = { seats: [], lines: [], ownerLines: [], groups: [] };

const chips = (entries: ReadonlyArray<ListEntry>): ReactElement | Array<ReactElement> =>
  entries.length === 0 ? (
    <FieldNone />
  ) : (
    entries.map((entry) => (
      <ToolChip key={entry.label} signed {...(entry.mark === null ? {} : { mark: entry.mark })}>
        {entry.label}
      </ToolChip>
    ))
  );

/**
 * An org chart change (docs/org-write-design.md): the amber box for each dispatch or consult it
 * gains, its edits in order, what it does, and the chart's seats and lines before and after. Worked
 * out here from the request's two shapes; agents by their Library names.
 */
export const OrgChange = ({ detail }: { readonly detail: OrgDetail }): ReactElement => {
  const agents = useAgents().data;
  const nameOf: AgentName = (id) => agents?.find((agent) => agent.id === id)?.name ?? `#${id}`;
  const before = detail.base ?? EMPTY;
  const effect = orgEffectOf(before, detail.proposed);
  const widened = widenedText(effect, nameOf);
  const rows = chartRows(before, detail.proposed, nameOf);
  return (
    <>
      {widened === null ? null : <WidenedBox>{widened}</WidenedBox>}
      <Section title="Changes, in order">
        <ol className="m-0 grid max-w-[90ch] list-decimal gap-1.5 pl-[22px] text-body leading-[1.55] text-prose">
          {detail.proposed.edits.map((edit, index) => (
            // the edits are a fixed list in the order they apply
            // eslint-disable-next-line react/no-array-index-key
            <li key={index}>{editSentence(edit, nameOf, 'you')}.</li>
          ))}
        </ol>
      </Section>
      <Section title="What it does">
        {effectLines(effect, nameOf).map((line) => (
          <p key={line} className="m-0 max-w-[90ch] text-body leading-[1.6] text-prose">
            {line}
          </p>
        ))}
      </Section>
      {rows.length === 0 ? null : (
        <Section title="Changed fields" label="Changed fields">
          <FieldTable aria-label="Changed fields">
            <FieldHeadRow />
            {rows.map((row) => (
              <FieldRow
                key={row.key}
                label={row.label}
                before={chips(row.before)}
                after={chips(row.after)}
              />
            ))}
          </FieldTable>
        </Section>
      )}
    </>
  );
};
