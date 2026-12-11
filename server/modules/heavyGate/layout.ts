export interface SlotLayout {
  slots: ReadonlyArray<ReadonlyArray<number>>;
  reserved: ReadonlyArray<number>;
}

export interface SlotGeometry {
  slotCores: number;
  reservedDivisor: number;
  minReservedCores: number;
}

const INTEGER = /^\d+$/;

export const parseCpuList = (list: string): Array<number> => {
  const cpus: Array<number> = [];
  for (const part of list.trim().split(',')) {
    const [firstText = '', lastText = firstText] = part.trim().split('-');
    if (
      !INTEGER.test(firstText) ||
      !INTEGER.test(lastText) ||
      Number(lastText) < Number(firstText)
    ) {
      throw new Error(`Not a CPU list: ${JSON.stringify(list)}`);
    }
    for (let cpu = Number(firstText); cpu <= Number(lastText); cpu += 1) cpus.push(cpu);
  }
  return [...new Set(cpus)].sort((left, right) => left - right);
};

export const allowedCpusFromStatus = (procStatus: string): Array<number> => {
  const line = procStatus
    .split('\n')
    .find((candidate) => candidate.startsWith('Cpus_allowed_list:'));
  if (line === undefined) throw new Error('/proc/self/status has no Cpus_allowed_list');
  return parseCpuList(line.slice('Cpus_allowed_list:'.length));
};

export const slotLayout = (
  cpus: ReadonlyArray<number>,
  { slotCores, reservedDivisor, minReservedCores }: SlotGeometry,
): SlotLayout => {
  const reservedCount = Math.max(minReservedCores, Math.floor(cpus.length / reservedDivisor));
  const slotCount = Math.max(0, Math.floor((cpus.length - reservedCount) / slotCores));
  const slots = Array.from({ length: slotCount }, (_, slotIndex) =>
    cpus.slice(slotIndex * slotCores, (slotIndex + 1) * slotCores),
  );
  return { slots, reserved: cpus.slice(slotCount * slotCores) };
};
