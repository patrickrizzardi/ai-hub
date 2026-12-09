import { useEffect, useState } from 'react';

const MS_PER_MINUTE = 60_000;

export const useMinuteClock = (): Date => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), MS_PER_MINUTE);
    return (): void => window.clearInterval(timer);
  }, []);
  return now;
};
