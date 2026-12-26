import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Icon } from '@/components/ui/Icon';
import type { Segment } from '@/components/ui/SegmentedControl';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { McpDatabaseKind } from '@shared/validation/McpServer';

import { Hint } from '../../secrets/components/dialogParts';
import { databaseKindWords } from '../logic/databaseDraft';

export type EntryKind = 'remote' | McpDatabaseKind;

const kindSegments: ReadonlyArray<Segment<EntryKind>> = [
  { value: 'remote', label: 'MCP server' },
  { value: 'postgres', label: databaseKindWords.postgres },
  { value: 'mysql', label: databaseKindWords.mysql },
  { value: 'redis', label: databaseKindWords.redis },
];

export const KindBadge = ({ kind }: { readonly kind: EntryKind }): ReactElement =>
  kind === 'remote' ? (
    <Badge tone="neutral" size="sm">
      MCP server
    </Badge>
  ) : (
    <Badge tone="strong" size="sm">
      <Icon name="database" size={10} />
      {databaseKindWords[kind]}
    </Badge>
  );

export const KindField = ({
  kind,
  onKindChange,
}: {
  readonly kind: EntryKind;
  readonly onKindChange: ((kind: EntryKind) => void) | null;
}): ReactElement => (
  <div className="grid gap-[7px]">
    <span
      aria-hidden={onKindChange === null ? undefined : true}
      className="text-label font-medium text-dim"
    >
      Kind
    </span>
    {onKindChange === null ? (
      <span className="flex flex-wrap items-center gap-2">
        <KindBadge kind={kind} />
        <Hint>Set when it was added. To change it, add a new one.</Hint>
      </span>
    ) : (
      <SegmentedControl<EntryKind>
        aria-label="Kind"
        framed
        className="max-sm:w-full! max-sm:*:flex-1"
        segments={kindSegments}
        value={kind}
        onValueChange={onKindChange}
      />
    )}
  </div>
);
