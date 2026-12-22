import type { ReactElement } from 'react';

import { reminderSummary } from '../logic/reminders';

export const ReminderSummaryLine = ({
  levels,
  everyTokens,
}: {
  readonly levels: ReadonlyArray<number>;
  readonly everyTokens: number;
}): ReactElement => {
  const { lead, sizes, tail } = reminderSummary(levels, everyTokens);
  return (
    <>
      {lead}
      {sizes === '' ? null : <span className="font-mono text-prose">{sizes}</span>}
      {tail}
    </>
  );
};
