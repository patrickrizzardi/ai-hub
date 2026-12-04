import type { LibraryChangeDetail } from '@shared/validation/LibraryChange';
import type { ReactElement, ReactNode } from 'react';

import { Badge } from '@/components/ui/Badge';
import { FieldHeadRow, FieldNone, FieldRow, FieldTable } from '@/components/ui/FieldTable';
import { Icon } from '@/components/ui/Icon';
import { ToolChip } from '@/components/ui/ToolChip';
import { WordMarks } from '@/components/ui/WordMarks';

import { useProjects, useRoles, useRules, useRunbooks } from '../../library/api/queries';
import { useMcpServers } from '../../mcpServers/api/queries';
import type { FieldChange, IdField, NameOf } from '../logic/changedFields';
import { changedFields, joinAnd, newItemFields, widenedBy } from '../logic/changedFields';
import { isScoped } from '../logic/scope';
import { wordDiff } from '../logic/wordDiff';
import { Section } from './DetailParts';

/** Names for the ids a change lists, read from the Library; a row that is gone reads as `#id`. */
const useNameOf = (): NameOf => {
  const roles = useRoles().data;
  const rules = useRules().data;
  const runbooks = useRunbooks().data;
  const projects = useProjects().data;
  const mcpServers = useMcpServers().data;
  const tables: Record<IdField, ReadonlyArray<{ id: number; name: string }> | undefined> = {
    roleIds: roles,
    ruleIds: rules,
    runbookIds: runbooks,
    projectIds: projects,
    mcpServerIds: mcpServers,
    excludedRuleIds: rules,
    excludedRunbookIds: runbooks,
  };
  return (field, id) => tables[field]?.find((row) => row.id === id)?.name ?? `#${id}`;
};

/** The fields the scope strip shows for a new rule or runbook. */
const inScopeStrip: ReadonlySet<string> = new Set(['triggerBy', 'globs', 'roleIds']);

/** One side of a field: the chips of a list, the text of a value, or "None". */
const valueOf = (change: FieldChange, side: 'before' | 'after', signed: boolean): ReactNode => {
  if (change.shape === 'text') {
    const text = change[side];
    if (text === null || text === '') {
      return <FieldNone />;
    }
    if (change.mono) {
      return <ToolChip mono>{text}</ToolChip>;
    }
    // an edited value (an update's before and after): its changed words brighter, as the diff's are
    const words =
      signed && change.before !== null && change.after !== null
        ? wordDiff(change.before, change.after)
        : null;
    return words === null ? (
      text
    ) : (
      <WordMarks segments={words[side]} side={side === 'before' ? 'removed' : 'added'} />
    );
  }
  const entries = change[side];
  if (entries.length === 0) {
    return <FieldNone />;
  }
  return entries.map((entry) => (
    <ToolChip
      key={entry.label}
      mono={change.mono}
      signed={signed}
      {...(entry.mark === null ? {} : { mark: entry.mark })}
    >
      {entry.label}
    </ToolChip>
  ));
};

/**
 * The amber box above what a change does whenever it widens an agent's permissions: a tool or a
 * project gained, or (an org chart change) a dispatch or a consult gained. `children` says what.
 */
export const WidenedBox = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control bg-warn-wash px-3 py-[9px] text-ui ring-1 ring-warn-hair ring-inset">
    <Badge tone="warn">
      <Icon name="warn" size={13} />
      Permissions widened
    </Badge>
    <span className="leading-normal">{children}</span>
  </div>
);

/**
 * What the request changes besides its long text. An update lists only the fields that differ,
 * before and after; a create lists what the new item will have. Both carry the "Permissions
 * widened" box when the agent gains a tool, a project or an MCP server.
 */
export const ChangeFields = ({
  detail,
}: {
  readonly detail: LibraryChangeDetail;
}): ReactElement | null => {
  const nameOf = useNameOf();
  const create = detail.operation === 'create';
  // a new rule or runbook's trigger and roles are in the scope strip above, not repeated here
  const changes = create
    ? newItemFields(detail, nameOf).filter(
        (change) => !(isScoped(detail) && inScopeStrip.has(change.key)),
      )
    : changedFields(detail, nameOf);
  if (changes.length === 0) {
    return null;
  }
  const adds = widenedBy(changes);
  const title = create ? `New ${detail.kind}` : 'Changed fields';
  return (
    <Section title={title} label={title}>
      {adds.length > 0 ? <WidenedBox>This change adds {joinAnd(adds)}</WidenedBox> : null}
      <FieldTable aria-label={title}>
        {create ? null : <FieldHeadRow />}
        {changes.map((change) => (
          <FieldRow
            key={change.key}
            label={change.label}
            {...(create ? {} : { before: valueOf(change, 'before', true) })}
            after={valueOf(change, 'after', !create)}
          />
        ))}
      </FieldTable>
    </Section>
  );
};
