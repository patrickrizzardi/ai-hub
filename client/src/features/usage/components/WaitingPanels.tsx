import type { UsageWaiting } from '@shared/validation/UsageCards';
import type { ReactElement } from 'react';

import { Tooltip } from '@/components/ui/Tooltip';

import { dayDateTime, dayMonth, formatUsageSecs } from '../logic/format';
import { Panel, PanelGrid } from './Panels';
import { Hint, Lines } from './TabSide';

/*
 * The two panels over the Waiting tables (docs/mockups/usage.html, `tabWaiting`): the cards that
 * wait on the owner now, longest first, and the cards that reached done in each of the last four
 * weeks as bars. Neither follows the range: the first is now, the second is the account's last four
 * weeks.
 */

const Bars = ({
  weeks,
  timeZone,
}: {
  readonly weeks: UsageWaiting['finishedPerWeek'];
  readonly timeZone: string;
}): ReactElement => {
  const max = Math.max(1, ...weeks.map((week) => week.cards));
  const last = weeks.length - 1;
  const tip = (week: UsageWaiting['finishedPerWeek'][number], index: number): string =>
    `Week from ${dayDateTime(week.from, timeZone)}${index === last ? ', so far' : ''}: ${week.cards} ${week.cards === 1 ? 'card' : 'cards'}`;
  return (
    <div className="px-0 pt-2 pb-1">
      <div
        role="group"
        aria-label="Cards finished per week"
        className="relative ml-10 flex h-[170px] items-end gap-0.5 border-b border-line-solid"
      >
        {[0.5, 1].map((fraction) => (
          <span
            key={fraction}
            aria-hidden="true"
            style={{ bottom: `${fraction * 100}%` }}
            className="pointer-events-none absolute right-0 left-0 border-t border-dashed border-line"
          >
            <span className="absolute right-[calc(100%+6px)] -translate-y-1/2 font-mono text-micro leading-none whitespace-nowrap text-faint">
              {Number.isInteger(max * fraction) ? max * fraction : (max * fraction).toFixed(1)}
            </span>
          </span>
        ))}
        {weeks.map((week, index) => (
          <Tooltip key={week.from} content={tip(week, index)}>
            <div
              role="img"
              tabIndex={0}
              aria-label={tip(week, index)}
              className="relative flex h-full min-w-0 flex-1 flex-col-reverse hover:brightness-125 focus-visible:outline-2 focus-visible:outline-acc"
            >
              <i
                aria-hidden="true"
                className="block w-full flex-none bg-acc"
                style={{ height: `${((week.cards / max) * 100).toFixed(2)}%` }}
              />
            </div>
          </Tooltip>
        ))}
      </div>
      <div aria-hidden="true" className="ml-10 flex gap-0.5 pt-1.5">
        {weeks.map((week) => (
          <span
            key={week.from}
            className="min-w-0 flex-1 overflow-hidden text-center font-mono text-micro leading-none whitespace-nowrap text-faint"
          >
            {`from ${dayMonth(week.from, timeZone)}`}
          </span>
        ))}
      </div>
    </div>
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
