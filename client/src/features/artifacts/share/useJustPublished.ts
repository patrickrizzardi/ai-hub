import { useEffect, useState } from 'react';

const OK_LINE_MS = 4000;

export const useJustPublished = (): {
  readonly publishedAt: Date | null;
  readonly markPublished: () => void;
} => {
  const [publishedAt, setPublishedAt] = useState<Date | null>(null);
  useEffect(() => {
    if (publishedAt === null) return undefined;
    const timer = setTimeout(() => setPublishedAt(null), OK_LINE_MS);
    return (): void => clearTimeout(timer);
  }, [publishedAt]);
  return { publishedAt, markPublished: (): void => setPublishedAt(new Date()) };
};
