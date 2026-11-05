/*
 * How the Toolchains screens write a size and a time. A size is what the cache's disk holds, which
 * `du` counts in blocks, so it is written the way `du -h` and `df -h` write it (1 MB is 1,048,576
 * bytes) and the page agrees with what the owner reads on the host.
 */

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

/** "213 MB", "1.07 GB": whole megabytes, two decimals from a gigabyte up. */
export const formatSize = (bytes: number): string => {
  const kilobytes = Math.round(bytes / KB);
  const megabytes = Math.round(bytes / MB);
  // a size that rounds up to the next unit's first step reads in that unit ("1.00 GB", never "1024 MB")
  if (bytes >= GB || megabytes >= 1024) {
    return `${(bytes / GB).toFixed(2)} GB`;
  }
  if (bytes >= MB || kilobytes >= 1024) {
    return `${megabytes} MB`;
  }
  if (bytes >= KB) {
    return `${kilobytes} KB`;
  }
  return `${bytes} B`;
};

const unit = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** How long ago, in the words the rows use: "just now", "4 min ago", "3 hours ago", "12 days ago". */
export const agoWords = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  if (seconds < 45) {
    return 'just now';
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${unit(hours, 'hour')} ago` : `${unit(Math.round(hours / 24), 'day')} ago`;
};

/** "A", "A and B", "A, B and C": project names in a sentence. */
export const nameList = (names: ReadonlyArray<string>): string => {
  if (names.length <= 1) {
    return names[0] ?? '';
  }
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
};
