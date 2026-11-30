import type { ReactElement } from 'react';
import { useState } from 'react';

import { useNow } from '@/lib/clock';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { browserTimeZone, useUsageReconnect } from './api/queries';
import { useAccountInView } from './api/useAccountInView';
import { EfficiencyView } from './components/EfficiencyView';
import { MachineView } from './components/MachineView';
import type { ViewProps } from './components/pageParts';
import { QualityView } from './components/QualityView';
import { ReliabilityView } from './components/ReliabilityView';
import { RulesView } from './components/RulesView';
import { SpendView } from './components/SpendView';
import { ToolsView } from './components/ToolsView';
import { TrendsView } from './components/TrendsView';
import { UsageFrame } from './components/UsageFrame';
import { WaitingView } from './components/WaitingView';
import type { UsageTabId } from './logic/tabs';
import { tabParam } from './logic/tabs';
import type { LensViews } from './logic/useLensViews';
import { useLensViews } from './logic/useLensViews';
import { useTableViews } from './logic/useTableViews';
import { useUsageAddress } from './logic/useUsageAddress';

/*
 * The Usage page (docs/mockups/usage.html): where the user's tokens, time and cache go, on one Claude
 * account at a time. An account line and a strip of nine tabs head it; Spend is the page as it began
 * (SpendView.tsx) and every other tab has a view of its own (QualityView.tsx, EfficiencyView.tsx,
 * ToolsView.tsx, ReliabilityView.tsx, RulesView.tsx, WaitingView.tsx, TrendsView.tsx,
 * MachineView.tsx, which covers the machine and not an account). The tab, the
 * account (when it is not the default), the range and the rest of what a tab keeps live in the
 * address (?tab=efficiency&account=3&range=last), so a link or a reload opens the same view; the
 * account and range follow every tab but Rules and picker, whose figures are the user's own and
 * which follows the range alone (the account stays in the address for the other tabs). Another
 * account reads everything again and closes the open row, agent and every expanded row. The top
 * bar's meters stay global. At 700px and under the right-hand column goes and the tables become cards.
 */

/** The width at and under which the page is laid out for a phone (the mockup's media query). */
const phoneQuery = '(max-width: 700px)';

export const UsagePage = (): ReactElement => {
  useUsageReconnect();
  const address = useUsageAddress();
  const [timeZone] = useState(browserTimeZone);
  const now = useNow();
  const phone = useMediaQuery(phoneQuery);
  const tables = useTableViews();
  const views = useLensViews();
  const place = useAccountInView(address.accountId, address.range, timeZone);

  const shared: ViewProps = {
    address,
    place,
    timeZone,
    now,
    phone,
    tables,
    onAccountChange: (next) => {
      views.closeAll();
      const isDefault = place.accounts.some((one) => one.id === next && one.isDefault);
      address.set({ account: isDefault ? null : String(next), agent: null });
    },
  };
  return (
    <UsageFrame
      tab={address.tab}
      onTabChange={(tab) => address.set({ tab: tabParam(tab) })}
      account={place.account}
      timeZone={timeZone}
    >
      {view(address.tab, shared, views)}
    </UsageFrame>
  );
};

/** The view of a tab. */
const view = (tab: UsageTabId, shared: ViewProps, views: LensViews): ReactElement => {
  switch (tab) {
    case 'quality':
      return <QualityView {...shared} />;
    case 'efficiency':
      return <EfficiencyView {...shared} />;
    case 'tools':
      return <ToolsView {...shared} />;
    case 'reliability':
      return <ReliabilityView {...shared} />;
    case 'rules':
      return <RulesView {...shared} />;
    case 'waiting':
      return <WaitingView {...shared} />;
    case 'trends':
      return <TrendsView {...shared} />;
    case 'machine':
      return <MachineView {...shared} />;
    case 'spend':
    default:
      return <SpendView {...shared} views={views} />;
  }
};
