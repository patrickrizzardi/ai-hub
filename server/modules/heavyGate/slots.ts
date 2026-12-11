import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowedCpusFromStatus, slotLayout } from './layout';
import type { SlotLayout } from './layout';
import {
  HEAVY_MAX_SLOTS_PER_RUN,
  HEAVY_MIN_RESERVED_CORES,
  HEAVY_QUEUE_POLL_SECONDS,
  HEAVY_QUEUE_REPORT_SECONDS,
  HEAVY_RESERVED_DIVISOR,
  HEAVY_SLOT_CORES,
  HEAVY_SLOTS_DIR_NAME,
} from './settings';

export const heavySlotsDir = (): string => join(tmpdir(), HEAVY_SLOTS_DIR_NAME);

export const writeSlotFiles = (
  dir: string,
  layout: SlotLayout,
  maxSlotsPerRun: number = HEAVY_MAX_SLOTS_PER_RUN,
): void => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  writeFileSync(join(dir, 'queue'), '');
  writeFileSync(join(dir, 'waiters'), '');
  writeFileSync(join(dir, 'max'), `${maxSlotsPerRun}\n`);
  writeFileSync(join(dir, 'poll'), `${HEAVY_QUEUE_POLL_SECONDS}\n`);
  writeFileSync(join(dir, 'report-seconds'), `${HEAVY_QUEUE_REPORT_SECONDS}\n`);
  writeFileSync(
    join(dir, 'report-polls'),
    `${Math.ceil(HEAVY_QUEUE_REPORT_SECONDS / HEAVY_QUEUE_POLL_SECONDS)}\n`,
  );
  layout.slots.forEach((cores, slotIndex) => {
    writeFileSync(join(dir, `slot-${slotIndex}`), '');
    writeFileSync(join(dir, `cores-${slotIndex}`), `${cores.join(',')}\n`);
  });
  writeFileSync(join(dir, 'slots'), `${layout.slots.length}\n`);
};

let preparedDir: string | null = null;

export const startHeavySlots = (
  dir: string = heavySlotsDir(),
  procStatus: string = readFileSync('/proc/self/status', 'utf8'),
): SlotLayout => {
  const layout = slotLayout(allowedCpusFromStatus(procStatus), {
    slotCores: HEAVY_SLOT_CORES,
    reservedDivisor: HEAVY_RESERVED_DIVISOR,
    minReservedCores: HEAVY_MIN_RESERVED_CORES,
  });
  if (layout.slots.length === 0) {
    preparedDir = null;
    return layout;
  }
  writeSlotFiles(dir, layout);
  preparedDir = dir;
  return layout;
};

export const preparedHeavySlotsDir = (): string | null => preparedDir;

export const stopHeavySlots = (): void => {
  preparedDir = null;
};
