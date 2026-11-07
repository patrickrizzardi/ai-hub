import type { ReactElement, ReactNode } from 'react';

import { SegmentedControl } from '@/components/ui/SegmentedControl';

export type OrgView = 'design' | 'running' | 'states' | 'verifiers';

export const orgViews: ReadonlyArray<OrgView> = ['design', 'running', 'states', 'verifiers'];

const segments = [
  { value: 'design', label: 'Design' },
  { value: 'running', label: 'Running' },
  { value: 'states', label: 'States' },
  { value: 'verifiers', label: 'Verifiers' },
] as const;

interface OrgHeaderProps {
  readonly view: OrgView;
  readonly onViewChange: (view: OrgView) => void;
  /** Chips beside the title: the chart's size, the session count. */
  readonly chips?: ReactNode;
  /** One dim line after the chips. */
  readonly note?: ReactNode;
  /** Buttons before the view switch. */
  readonly actions?: ReactNode;
}

/**
 * The page's header row, the same on every view: title, what the view holds, its actions, the
 * switch. On a phone the note takes its own line and the switch the one under it.
 */
export const OrgHeader = ({
  view,
  onViewChange,
  chips,
  note,
  actions,
}: OrgHeaderProps): ReactElement => (
  <header className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-solid bg-rail px-4 py-[9px]">
    <h1 className="m-0 text-title leading-tight font-semibold tracking-[-0.015em]">Org chart</h1>
    {chips}
    {note === undefined ? null : (
      <span className="text-label text-dim max-[720px]:order-3 max-[720px]:basis-full">{note}</span>
    )}
    <span className="flex-1 max-[720px]:hidden" />
    {actions}
    <SegmentedControl
      aria-label="Org chart views"
      segments={segments}
      value={view}
      onValueChange={onViewChange}
      className="max-[720px]:order-4"
    />
  </header>
);
