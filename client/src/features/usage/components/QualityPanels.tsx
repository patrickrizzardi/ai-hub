import type { QualityLens, QualityWorker, RecurringFinding } from '@shared/validation/UsageCards';
import type { ReactElement } from 'react';

import { dayDateTime, runTime } from '../logic/format';
import { aroundChange, cardLine } from '../logic/quality';
import type { RecurringContext } from './qualityTables';
import { changeWeek } from './qualityTables';
import { Callout, Hint, Lines, Section } from './TabSide';

/*
 * What a row of the Quality tab's tables adds to the right-hand column (docs/mockups/usage.html,
 * `tabQuality`, each table's `extra`): a worker's cards, most rounds first; a reviewer's most
 * common findings; and where a recurring finding was raised, with the definition change that may
 * explain its fall.
 */

export const WorkerCards = ({ row }: { readonly row: QualityWorker }): ReactElement => (
  <Section title="Its cards, most rounds first">
    {row.cards.length === 0 ? (
      <Hint>No card is listed for it.</Hint>
    ) : (
      <Lines lines={row.cards.map(cardLine)} />
    )}
    {row.moreCards > 0 ? (
      <Hint>{`The ${row.cards.length} with the most rounds are listed; ${row.moreCards} more are not.`}</Hint>
    ) : null}
  </Section>
);

/** The lens's findings by text, most raised first, each with a bar as long as its share of the first's count. */
export const CommonFindings = ({ row }: { readonly row: QualityLens }): ReactElement => {
  const most = row.common[0]?.times ?? 1;
  return (
    <>
      {row.agents.length === 0 ? null : (
        <Section title="Run by">
          <Hint>{row.agents.join(', ')}</Hint>
        </Section>
      )}
      <Section title="Most common findings">
        {row.common.length === 0 ? (
          <Hint>It raised no finding in this range.</Hint>
        ) : (
          <div className="grid gap-2">
            {row.common.map((one) => (
              <div
                key={one.text}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-[3px] text-label"
              >
                <span className="[overflow-wrap:anywhere]">{one.text}</span>
                <span className="font-mono text-dim">{one.times}</span>
                <span className="col-span-full h-[3px]">
                  <i
                    className="block h-full bg-acc-2 opacity-60"
                    style={{ width: `${((one.times / most) * 100).toFixed(1)}%` }}
                  />
                </span>
              </div>
            ))}
          </div>
        )}
        {row.moreCommon > 0 ? (
          <Hint>{`The ${row.common.length} most raised are listed; ${row.moreCommon} other findings are not.`}</Hint>
        ) : null}
      </Section>
    </>
  );
};

/** The change to the worker's definition, if the library recorded one, and where the finding was raised. */
export const WhereRaised = ({
  row,
  context,
}: {
  readonly row: RecurringFinding;
  readonly context: RecurringContext;
}): ReactElement => {
  const { definitionChange: change } = row;
  const around = aroundChange(row.perWeek, changeWeek(row, context));
  return (
    <>
      {change === null ? (
        <Hint>
          {`No approved library change to ${row.worker.name}’s definition is recorded since this finding was first raised. A definition you edited directly is not in the library’s history, so it can carry no marker.`}
        </Hint>
      ) : (
        <Callout>
          {`${row.worker.name}’s definition changed ${dayDateTime(change.at, context.timeZone)} (an approved library change): “${change.reason}” `}
          {around.before === null
            ? `Raised ${around.since} ${around.since === 1 ? 'time' : 'times'} in the last four weeks, all after it.`
            : `Raised ${around.before} ${around.before === 1 ? 'time' : 'times'} in the weeks before that week, and ${around.since} in it and since.`}
        </Callout>
      )}
      <Section title="Where it was raised, newest first">
        <Lines
          lines={row.raised.map((one, index) => ({
            key: `${one.task.id}-${one.round}-${one.at}-${index}`,
            name: one.task.title,
            figure: `round ${one.round}`,
            more: runTime(one.at, context.timeZone, context.now),
          }))}
        />
        {row.moreRaised > 0 ? (
          <Hint>{`The newest ${row.raised.length} raises are listed; ${row.moreRaised} older ones are not.`}</Hint>
        ) : null}
      </Section>
    </>
  );
};
