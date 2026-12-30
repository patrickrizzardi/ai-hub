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
