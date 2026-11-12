import type { UsageAccount, UsageLens, UsageRangeName } from '@shared/validation/UsageStats';
import { usageLenses, usageRanges } from '@shared/validation/UsageStats';
import type { ReactElement, ReactNode } from 'react';

import { SearchBox } from '@/components/ui/SearchBox';
import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { rangeLabels } from '../logic/format';

/*
 * The toolbar over the list (docs/mockups/usage.html, `.tools`): which lens the list is, with each
 * lens's count, the range, the Claude account (the default one tagged), the search box and the
 * Columns control. A tab other than Spend has the range and the account switch and its own
 * switches after them (`TabToolbar`). The account switch shows only with two accounts or more; on
 * the tab that covers both accounts it is dimmed and chooses nothing. On a
 * phone each switch scrolls sideways inside its own row, the search box fills a row, and every
 * target is 40px tall.
 */

const switchOnPhone =
  'max-[700px]:max-w-full max-[700px]:flex-nowrap max-[700px]:overflow-x-auto max-[700px]:[scrollbar-width:none] max-[700px]:[&>button]:min-h-10 max-[700px]:[&>button]:flex-none';

const lensLabels: Readonly<Record<UsageLens, string>> = {
  agents: 'Agents',
  chats: 'Chats',
  tasks: 'Tasks',
  plans: 'Plans',
};

interface PlaceProps {
  readonly range: UsageRangeName;
  readonly onRangeChange: (range: UsageRangeName) => void;
  /** The user's accounts, oldest first; empty while they load. */
  readonly accounts: ReadonlyArray<UsageAccount>;
  /** The account in view. */
  readonly accountId: number | null;
  readonly onAccountChange: (accountId: number) => void;
  /**
   * True on a tab whose figures belong to the user and not to one account (Rules and picker): the
   * account switch stays in place, dimmed, with no account chosen and none choosable.
   */
  readonly accountOff?: boolean;
}

const Row = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-[18px] py-3 max-[700px]:gap-2 max-[700px]:px-3.5 max-[700px]:pt-3 max-[700px]:pb-2">
    {children}
  </div>
);

/** The range and the account: the switches every tab shares. */
const RangeAndAccount = ({
  range,
  onRangeChange,
  accounts,
  accountId,
  onAccountChange,
  accountOff = false,
}: PlaceProps): ReactElement => (
  <>
    <SegmentedControl
      aria-label="Range"
      framed
      className={switchOnPhone}
      value={range}
      onValueChange={onRangeChange}
      segments={usageRanges.map((one) => ({ value: one, label: rangeLabels[one] }))}
    />
    {accounts.length < 2 ? null : (
      <SegmentedControl
        aria-label="Account"
        framed
        className={switchOnPhone}
        value={accountOff ? '' : String(accountId)}
        onValueChange={(next) => onAccountChange(Number(next))}
        segments={accounts.map((account) => ({
          value: String(account.id),
          disabled: accountOff,
          label: (
            <>
              {account.name}
              {account.isDefault ? (
                <em className="ml-1.5 font-mono text-micro text-faint not-italic">default</em>
              ) : null}
            </>
          ),
        }))}
      />
    )}
  </>
);

/** A tab other than Spend: the range, the account, and the tab's own switches after them. */
export const TabToolbar = ({
  children,
  ...place
}: PlaceProps & { readonly children?: ReactNode }): ReactElement => (
  <Row>
    <RangeAndAccount {...place} />
    {children}
  </Row>
);

interface UsageToolbarProps extends PlaceProps {
  readonly lens: UsageLens;
  readonly onLensChange: (lens: UsageLens) => void;
  /** Each lens's row count in the range; undefined while it loads. */
  readonly counts: Readonly<Record<UsageLens, number | undefined>>;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  /** The lens table's Columns control, after the search box. */
  readonly columns: ReactNode;
}

export const UsageToolbar = ({
  lens,
  onLensChange,
  counts,
  query,
  onQueryChange,
  columns,
  ...place
}: UsageToolbarProps): ReactElement => (
  <Row>
    <SegmentedControl
      aria-label="View by"
      framed
      className={switchOnPhone}
      value={lens}
      onValueChange={onLensChange}
      segments={usageLenses.map((one) => ({
        value: one,
        label: (
          <>
            {lensLabels[one]}
            <em className="ml-1.5 font-mono text-micro text-faint not-italic">
              {counts[one] ?? '·'}
            </em>
          </>
        ),
      }))}
    />
    <RangeAndAccount {...place} />
    <span className="flex-1 max-[700px]:hidden" />
    <SearchBox
      aria-label={`Search ${lens}`}
      placeholder={`Search ${lens}`}
      value={query}
      onValueChange={onQueryChange}
      className="w-60 max-[700px]:w-full max-[700px]:py-0 max-[700px]:[&_input]:min-h-10"
    />
    {columns}
  </Row>
);
