import type {
  QualityLens,
  QualityWorker,
  RecurringFinding,
  UsageQuality,
} from '@shared/validation/UsageCards';
import type { ReactElement } from 'react';

import { readFailure, useAgentRows, useQuality } from '../api/queries';
import { agentInfosOf, agentModelsByName } from '../logic/agentInfos';
import {
  compareLabel,
  figureChange,
  formatRate,
  formatUsageSecs,
  rangeWords,
} from '../logic/format';
import { qualityAbout, qualityTips, recurringKey, weekWindowStart } from '../logic/quality';
import type { Picked } from '../logic/usePickedRow';
import { usePickedRow } from '../logic/usePickedRow';
import { tableState } from '../logic/useTableViews';
import { Loading, Note } from './Notes';
import type { ViewProps } from './pageParts';
import { CommonFindings, WhereRaised, WorkerCards } from './QualityPanels';
import type { RecurringContext } from './qualityTables';
import { recurringSpec, reviewerSpec, workerSpec } from './qualityTables';
import type { SideContext } from './TabSide';
import { Hint, TabAbout, TabSide } from './TabSide';
import type { TabTableSpec } from './TabTable';
import { TabTable } from './TabTable';
import { Tiles } from './Tiles';
import { AsideSlot } from './UsageFrame';
import { TabToolbar } from './UsageToolbar';

/*
 * The Quality tab (docs/mockups/usage.html, `tabQuality`): which workers' cards come back from
 * review, which reviewers find the most, and which findings recur against which worker. Four tiles
 * with their change on the range before, the range and account switches, and three tables: rework
 * per worker, reviewer yield per verifier lens, and recurring findings. A row of a table opens
 * everything it holds in the right-hand column: a worker's cards, a lens's most common findings,
 * where a finding was raised. The read is `GET /usage/tabs/quality` (shared/validation/UsageCards.ts).
 */

const QualityTiles = ({
  data,
  timeZone,
}: {
  readonly data: UsageQuality;
  readonly timeZone: string;
}): ReactElement => {
  const { tiles } = data;
  const earlier = data.range.previous !== null;
  const decimal = (value: number | null): string => (value === null ? '·' : value.toFixed(1));
  return (
    <Tiles
      against={compareLabel(data.range, timeZone)}
      tiles={[
        {
          name: 'First-pass rate',
          value: tiles.firstPass.value === null ? '·' : formatRate(tiles.firstPass.value),
          unit: `of ${tiles.done.value} done`,
          tip: qualityTips.firstPass,
          change: figureChange(tiles.firstPass.value, tiles.firstPass.previous, earlier, 'points'),
        },
        {
          name: 'Rounds per task',
          value: decimal(tiles.roundsPerTask.value),
          tip: qualityTips.rounds,
          change: figureChange(
            tiles.roundsPerTask.value,
            tiles.roundsPerTask.previous,
            earlier,
            'percent',
          ),
        },
        {
          name: 'Findings per task',
          value: decimal(tiles.findingsPerTask.value),
          tip: qualityTips.findings,
          change: figureChange(
            tiles.findingsPerTask.value,
            tiles.findingsPerTask.previous,
            earlier,
            'percent',
          ),
        },
        {
          name: 'Review to pass',
          value:
            tiles.reviewToPassSecs.value === null
              ? '·'
              : formatUsageSecs(tiles.reviewToPassSecs.value),
          unit: 'median',
          tip: qualityTips.reviewToPass,
          change: figureChange(
            tiles.reviewToPassSecs.value,
            tiles.reviewToPassSecs.previous,
            earlier,
            'percent',
          ),
        },
      ]}
    />
  );
};

/** The right-hand column: where the figures come from, or what the picked row holds. */
const QualityAside = ({
  data,
  picked,
  workers,
  reviewers,
  recurring,
  context,
  side,
}: {
  readonly data: UsageQuality | undefined;
  readonly picked: Picked | null;
  readonly workers: TabTableSpec<QualityWorker>;
  readonly reviewers: TabTableSpec<QualityLens>;
  readonly recurring: TabTableSpec<RecurringFinding>;
  readonly context: RecurringContext;
  readonly side: SideContext;
}): ReactElement => {
  if (picked === null) {
    return (
      <TabAbout
        about={qualityAbout.map((text) => (
          <Hint key={text}>{text}</Hint>
        ))}
      />
    );
  }
  if (picked.table === reviewers.id) {
    return (
      <TabSide<QualityLens>
        spec={reviewers}
        row={data?.reviewers.find((row) => row.lens === picked.key) ?? null}
        pickedName={picked.name}
        extra={(row) => <CommonFindings row={row} />}
        {...side}
      />
    );
  }
  if (picked.table === recurring.id) {
    return (
      <TabSide<RecurringFinding>
        spec={recurring}
        row={data?.recurring.find((row) => recurringKey(row) === picked.key) ?? null}
        pickedName={picked.name}
        extra={(row) => <WhereRaised row={row} context={context} />}
        {...side}
      />
    );
  }
  return (
    <TabSide<QualityWorker>
      spec={workers}
      row={data?.workers.find((row) => row.key === picked.key) ?? null}
      pickedName={picked.name}
      extra={(row) => <WorkerCards row={row} />}
      {...side}
    />
  );
};

export const QualityView = ({
  address,
  place,
  timeZone,
  now,
  phone,
  tables,
  onAccountChange,
}: ViewProps): ReactElement => {
  const { range, set } = address;
  const clock = { timeZone, now };
  const { failed, accounts, account, scope } = place;
  const { picked, focusSignal, pick, close } = usePickedRow();
  const answer = useQuality(scope);
  const agentRows = useAgentRows(scope);
  const { data } = answer;
  const agentLens = agentRows.data?.lens === 'agents' ? agentRows.data.rows : null;
  const context: RecurringContext = {
    windowStart: weekWindowStart(account?.weekResetsAt ?? null, now),
    now,
    timeZone,
  };
  const workers = workerSpec(agentLens === null ? null : agentInfosOf(agentLens));
  const reviewers = reviewerSpec(agentLens === null ? null : agentModelsByName(agentLens));
  const recurring = recurringSpec(data?.recurring ?? [], context);

  return (
    <>
      {failed === null ? null : <Note>{failed}</Note>}
      {data === undefined ? null : <QualityTiles data={data} timeZone={timeZone} />}
      <TabToolbar
        range={range}
        onRangeChange={(next) => set({ range: next === 'week' ? null : next })}
        accounts={accounts}
        accountId={scope.accountId}
        onAccountChange={(next) => {
          close();
          onAccountChange(next);
        }}
      />
      {answer.error === null ? null : <Note>{readFailure(answer.error)}</Note>}
      {data === undefined && answer.error === null ? <Loading label="Loading quality" /> : null}
      {data === undefined ? null : (
        <>
          <TabTable<QualityWorker>
            spec={workers}
            rows={data.workers}
            {...tableState(tables, picked, workers.id)}
            onSelect={(key) =>
              pick(workers.id, key, data.workers.find((row) => row.key === key)?.name ?? key)
            }
            phone={phone}
            clock={clock}
          />
          <TabTable<QualityLens>
            spec={reviewers}
            rows={data.reviewers}
            {...tableState(tables, picked, reviewers.id)}
            onSelect={(key) => pick(reviewers.id, key, key)}
            phone={phone}
            clock={clock}
          />
          <TabTable<RecurringFinding>
            spec={recurring}
            rows={data.recurring}
            {...tableState(tables, picked, recurring.id)}
            onSelect={(key) =>
              pick(
                recurring.id,
                key,
                data.recurring.find((row) => recurringKey(row) === key)?.text ?? key,
              )
            }
            phone={phone}
            clock={clock}
          />
        </>
      )}
      <AsideSlot
        label={picked === null ? 'Where the figures come from' : `${picked.name} details`}
        detailOpen={picked !== null}
      >
        <QualityAside
          data={data}
          picked={picked}
          workers={workers}
          reviewers={reviewers}
          recurring={recurring}
          context={context}
          side={{
            tabName: 'Quality',
            rangeWords: rangeWords[range],
            onClose: close,
            phone,
            focusSignal,
            clock,
          }}
        />
      </AsideSlot>
    </>
  );
};
