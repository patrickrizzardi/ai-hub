import { closeSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowedCpusFromStatus, slotLayout } from './layout';
import type { SlotGeometry, SlotLayout } from './layout';
import {
  HEAVY_MAX_SLOTS_PER_RUN,
  HEAVY_MIN_RESERVED_CORES,
  HEAVY_QUEUE_POLL_SECONDS,
  HEAVY_QUEUE_TICKETS,
  HEAVY_RESERVED_DIVISOR,
  HEAVY_SLOT_CORES,
  HEAVY_SLOTS_DIR_NAME,
} from './settings';

export const heavySlotsDir = (): string => join(tmpdir(), HEAVY_SLOTS_DIR_NAME);

const ensureLockFile = (path: string): void => {
  closeSync(openSync(path, 'a'));
};

const replaceFile = (path: string, text: string): void => {
  const staging = `${path}.new`;
  writeFileSync(staging, text);
  renameSync(staging, path);
};

export const writeSlotFiles = (
  dir: string,
  layout: SlotLayout,
  maxSlotsPerRun: number = HEAVY_MAX_SLOTS_PER_RUN,
): void => {
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  for (const lockFile of ['queue', 'waiters']) ensureLockFile(join(dir, lockFile));
  replaceFile(join(dir, 'max'), `${maxSlotsPerRun}\n`);
  replaceFile(join(dir, 'poll'), `${HEAVY_QUEUE_POLL_SECONDS}\n`);
  replaceFile(join(dir, 'tickets'), `${HEAVY_QUEUE_TICKETS}\n`);
  for (let ticket = 0; ticket < HEAVY_QUEUE_TICKETS; ticket += 1) {
    ensureLockFile(join(dir, `ticket-${ticket}`));
  }
  layout.slots.forEach((cores, slotIndex) => {
    ensureLockFile(join(dir, `slot-${slotIndex}`));
    replaceFile(join(dir, `cores-${slotIndex}`), `${cores.join(',')}\n`);
  });
  replaceFile(join(dir, 'slots'), `${layout.slots.length}\n`);
};

let preparedDir: string | null = null;

export const startHeavySlots = (
  dir: string = heavySlotsDir(),
  procStatus: string = readFileSync('/proc/self/status', 'utf8'),
  geometry: SlotGeometry = {
    slotCores: HEAVY_SLOT_CORES,
    reservedDivisor: HEAVY_RESERVED_DIVISOR,
    minReservedCores: HEAVY_MIN_RESERVED_CORES,
  },
): SlotLayout => {
  const layout = slotLayout(allowedCpusFromStatus(procStatus), geometry);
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
