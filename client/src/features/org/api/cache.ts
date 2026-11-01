import type { QueryClient } from '@tanstack/react-query';

import { removeRow, upsertRow } from '@/features/library/api/cache';

import type { OrgChart, OrgLine, OrgOwnerLine, OrgSeat } from './types';

/** The one key the chart is cached under; a seat or line write swaps its row into this. */
export const orgKeys = { chart: ['org', 'chart'] as const };

/*
 * Own writes: a write answers with the full row and it goes straight into the cached chart, with
 * no refetch (.claude/rules/transport-and-state.md). GET /org is the source of truth on load and
 * after a reconnect.
 */

export const swapSeat = (client: QueryClient, seat: OrgSeat): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) =>
    chart === undefined ? undefined : { ...chart, seats: upsertRow(chart.seats, seat) ?? [] },
  );
};

/**
 * A seat has one delegator at most, and the server answers a delegate line onto a seat that had one
 * with the new row alone, having deleted the old line in the same write. So a delegate row coming in
 * takes out any other delegate line into the same seat; owner lines are a table of their own and stay.
 */
export const swapLine = (client: QueryClient, line: OrgLine): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) => {
    if (chart === undefined) {
      return undefined;
    }
    const kept =
      line.kind === 'delegate'
        ? chart.lines.filter(
            (row) =>
              row.id === line.id || row.kind !== 'delegate' || row.toSeatId !== line.toSeatId,
          )
        : chart.lines;
    return { ...chart, lines: upsertRow(kept, line) ?? [] };
  });
};

export const swapOwnerLine = (client: QueryClient, line: OrgOwnerLine): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) =>
    chart === undefined
      ? undefined
      : { ...chart, ownerLines: upsertRow(chart.ownerLines, line) ?? [] },
  );
};

/**
 * A seat the server deleted takes its lines and its owner line with it (the database cascades), so
 * they leave too.
 */
export const dropSeat = (client: QueryClient, id: number): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) =>
    chart === undefined
      ? undefined
      : {
          ...chart,
          seats: removeRow(chart.seats, id) ?? [],
          lines: chart.lines.filter((line) => line.fromSeatId !== id && line.toSeatId !== id),
          ownerLines: chart.ownerLines.filter((line) => line.seatId !== id),
        },
  );
};

export const dropLine = (client: QueryClient, id: number): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) =>
    chart === undefined ? undefined : { ...chart, lines: removeRow(chart.lines, id) ?? [] },
  );
};

export const dropOwnerLine = (client: QueryClient, id: number): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) =>
    chart === undefined
      ? undefined
      : { ...chart, ownerLines: removeRow(chart.ownerLines, id) ?? [] },
  );
};
