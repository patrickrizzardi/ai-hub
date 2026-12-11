import { join } from 'node:path';
import { IDLE_BIN_FOLDER } from '../bashIdle/launch';
import { HEAVY_GATE_DIR, installHeavyShims } from './shims';
import { preparedHeavySlotsDir } from './slots';

export interface HeavyBind {
  path: string;
  readOnly: boolean;
}

export const heavyBinds = (): Array<HeavyBind> => {
  const leaseDir = preparedHeavySlotsDir();
  if (leaseDir === null) return [];
  return [
    { path: HEAVY_GATE_DIR, readOnly: true },
    { path: leaseDir, readOnly: true },
  ];
};

export const installLaunchHeavyGate = (
  scratchHome: string,
  home: string,
  searchPath: string,
): void => {
  const leaseDir = preparedHeavySlotsDir();
  if (leaseDir === null) return;
  installHeavyShims(
    join(scratchHome, IDLE_BIN_FOLDER),
    join(home, IDLE_BIN_FOLDER),
    leaseDir,
    searchPath,
  );
};
