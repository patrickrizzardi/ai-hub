export const MAX_CONCURRENT_MEASUREMENT_CLIS = 4;

let running = 0;
const waiting: Array<() => void> = [];

export const withMeasurementSlot = async <Result>(work: () => Promise<Result>): Promise<Result> => {
  if (running >= MAX_CONCURRENT_MEASUREMENT_CLIS) {
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  } else {
    running += 1;
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) running -= 1;
    else next();
  }
};
