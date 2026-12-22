import { useEffect, useState } from 'react';

export const useSecondsLeft = (totalMs: number): number => {
  const [left, setLeft] = useState(Math.ceil(totalMs / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => setLeft((held) => Math.max(0, held - 1)), 1000);
    return (): void => window.clearInterval(timer);
  }, []);
  return left;
};
