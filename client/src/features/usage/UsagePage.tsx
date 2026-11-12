import type { ReactElement } from 'react';
import { useState } from 'react';

import { useNow } from '@/lib/clock';
import { useMediaQuery } from '@/lib/useMediaQuery';

import { browserTimeZone, useUsageReconnect } from './api/queries';
import { useAccountInView } from './api/useAccountInView';
import { EfficiencyView } from './components/EfficiencyView';
import type { ViewProps } from './components/pageParts';
import { QualityView } from './components/QualityView';
import { ReliabilityView } from './components/ReliabilityView';
import { SpendView } from './components/SpendView';
import { TrendsView } from './components/TrendsView';
import { UnbuiltView } from './components/UnbuiltView';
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
 * account at a time. An account line and a strip of eight tabs head it; Spend is the page as it began
 * (SpendView.tsx), Quality, Efficiency, Reliability, Waiting and Trends are built (QualityView.tsx,
 * EfficiencyView.tsx, ReliabilityView.tsx, WaitingView.tsx, TrendsView.tsx), and every other tab
 * says it is not built yet (UnbuiltView.tsx). The tab, the account (when it is not the default), the
 * range and the rest of what a tab keeps live in the address (?tab=efficiency&account=3&range=last),
 * so a link or a reload
 * opens the same view; the account and range follow every built tab. Another account reads
 * everything again and closes the open row, agent and every expanded row. The top bar's meters stay
 * global. At 700px and under the right-hand column goes and the tables become cards.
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

/** The view of a tab; each part that builds a tab adds its branch and loses that tab's line below. */
const view = (tab: UsageTabId, shared: ViewProps, views: LensViews): ReactElement => {
  if (tab === 'spend') {
    return <SpendView {...shared} views={views} />;
  }
  if (tab === 'quality') {
    return <QualityView {...shared} />;
  }
  if (tab === 'efficiency') {
    return <EfficiencyView {...shared} />;
  }
  if (tab === 'trends') {
    return <TrendsView {...shared} />;
  }
  if (tab === 'reliability') {
    return <ReliabilityView {...shared} />;
  }
  return tab === 'waiting' ? <WaitingView {...shared} /> : <UnbuiltView {...shared} />;
};
