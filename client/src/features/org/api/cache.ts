import type { QueryClient } from '@tanstack/react-query';

import { removeRow, upsertRow } from '@/features/library/api/cache';

import type { OrgChart, OrgGroup, OrgLine, OrgOwnerLine, OrgSeat } from './types';

/**
 * The chart's key, which a seat or line write swaps its row into, and the org's verifier list's,
 * which a PUT of the list replaces.
 */
export const orgKeys = {
  chart: ['org', 'chart'] as const,
  verifiers: ['org', 'verifiers'] as const,
};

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

export const swapLine = (client: QueryClient, line: OrgLine): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) =>
    chart === undefined ? undefined : { ...chart, lines: upsertRow(chart.lines, line) ?? [] },
  );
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

export const swapGroup = (client: QueryClient, group: OrgGroup): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) =>
    chart === undefined ? undefined : { ...chart, groups: upsertRow(chart.groups, group) ?? [] },
  );
};

/** The seats an assignment answered with, each swapped in by id. */
export const swapSeats = (client: QueryClient, seats: ReadonlyArray<OrgSeat>): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) => {
    if (chart === undefined) {
      return undefined;
    }
    const answered = new Map(seats.map((seat) => [seat.id, seat]));
    return { ...chart, seats: chart.seats.map((seat) => answered.get(seat.id) ?? seat) };
  });
};

/** A group the server deleted: its seats stay and are ungrouped (the database nulls their groupId). */
export const dropGroup = (client: QueryClient, id: number): void => {
  client.setQueryData<OrgChart>(orgKeys.chart, (chart) =>
    chart === undefined
      ? undefined
      : {
          ...chart,
          groups: removeRow(chart.groups, id) ?? [],
          seats: chart.seats.map((seat) =>
            seat.groupId === id ? { ...seat, groupId: null } : seat,
          ),
        },
  );
};
