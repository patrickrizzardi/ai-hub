import { plural } from '@/lib/words';
import type { UsageWaiting } from '@shared/validation/UsageCards';
import type { ReactElement } from 'react';

import { dayDateTime, dayMonth, formatUsageSecs } from '../logic/format';
import { BarChart } from './BarChart';
import { Panel, PanelGrid } from './Panels';
import { Hint, Lines } from './TabSide';

const Bars = ({
  weeks,
  timeZone,
}: {
  readonly weeks: UsageWaiting['finishedPerWeek'];
  readonly timeZone: string;
}): ReactElement => {
  const last = weeks.length - 1;
  return (
    <BarChart
      label="Cards finished per week"
      focusable
      format={(value) => (Number.isInteger(value) ? String(value) : value.toFixed(1))}
      columns={weeks.map((week, index) => ({
        key: week.from,
        axis: `from ${dayMonth(week.from, timeZone)}`,
        tip: `Week from ${dayDateTime(week.from, timeZone)}${index === last ? ', so far' : ''}: ${plural(week.cards, 'card')}`,
        parts: [{ key: 'cards', colour: 'bg-acc', value: week.cards }],
      }))}
    />
  );
};

export const WaitingPanels = ({
  data,
  timeZone,
}: {
  readonly data: UsageWaiting;
  readonly timeZone: string;
}): ReactElement => (
  <PanelGrid>
    <Panel title="Longest waits on you now" tip="Cards blocked until you decide, longest first">
      {data.waitingOnOwner.length === 0 ? (
        <Hint>Nothing waits on you.</Hint>
      ) : (
        <>
          <Lines
            lines={data.waitingOnOwner.map((one) => {
              const more = [one.plan, one.reason].filter((part) => part !== null).join(' · ');
              return {
                key: String(one.task.id),
                name: one.task.title,
                figure: formatUsageSecs(one.secs),
                ...(more === '' ? {} : { more }),
              };
            })}
          />
          {data.tiles.waitingNow.cards > data.waitingOnOwner.length ? (
            <Hint>{`The longest ${data.waitingOnOwner.length} of ${data.tiles.waitingNow.cards} are listed.`}</Hint>
          ) : null}
        </>
      )}
    </Panel>
    <Panel
      title="Cards finished per week"
      tip="Cards that reached done in each of the account’s last four weeks, the newest still running"
    >
      <Bars weeks={data.finishedPerWeek} timeZone={timeZone} />
    </Panel>
  </PanelGrid>
);
