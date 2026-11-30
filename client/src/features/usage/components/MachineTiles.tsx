import type { ResourceUsageLive } from '@shared/validation/ResourceUsage';
import type { ReactElement } from 'react';

import {
  cpuShare,
  formatCores,
  formatMemory,
  formatShare,
  machineMemoryHot,
  memoryFigure,
  serviceBreakdown,
  sessionBreakdown,
} from '../logic/machine';
import { Tiles } from './Tiles';

/*
 * The four tiles under the Machine tab's status line (the approved frame of card #1473): CPU and
 * memory of everything the hub runs against the machine, the sessions running and the services
 * running. Memory's bar is the machine's own use, amber from 80% as the page's meters are; with no
 * machine reading (the answer names it in `problems`) the bars and the machine lines are left out.
 */

export const MachineTiles = ({ live }: { readonly live: ResourceUsageLive }): ReactElement => {
  const { machine, hub } = live;
  const hubCpu = cpuShare(hub.cpuCores, machine);
  const machineMemoryShare =
    machine === null || machine.memoryTotalBytes <= 0
      ? null
      : machine.memoryUsedBytes / machine.memoryTotalBytes;
  return (
    <Tiles
      against=""
      tiles={[
        {
          name: 'CPU, everything the hub runs',
          value: hubCpu === null ? hub.cpuCores.toFixed(1) : Math.round(hubCpu * 100),
          unit: hubCpu === null ? 'cores' : '%',
          ...(hubCpu === null ? {} : { meter: { percent: hubCpu * 100, warn: false } }),
          change: {
            kind: 'plain',
            dim: true,
            text:
              machine === null
                ? 'The machine’s total could not be read'
                : `${formatCores(hub.cpuCores, machine)} · machine total ${formatShare(machine.cpuFraction)}`,
          },
        },
        {
          name: 'Memory, everything the hub runs',
          value: memoryFigure(hub.memoryBytes).figure,
          unit: memoryFigure(hub.memoryBytes).unit,
          ...(machineMemoryShare === null
            ? {}
            : {
                meter: {
                  percent: machineMemoryShare * 100,
                  warn: machine !== null && machineMemoryHot(machine),
                },
              }),
          change: {
            kind: 'plain',
            dim: true,
            text:
              machine === null || machineMemoryShare === null
                ? 'The machine’s total could not be read'
                : `${formatShare(machineMemoryShare)} of ${formatMemory(machine.memoryTotalBytes)} with the machine’s own use`,
          },
        },
        {
          name: 'Sessions running',
          value: hub.sessions,
          change: { kind: 'plain', dim: true, text: sessionBreakdown(live) },
        },
        {
          name: 'Services running',
          value: hub.services,
          change: { kind: 'plain', dim: true, text: serviceBreakdown(live) },
        },
      ]}
    />
  );
};
