/**
 * A token count as the hub shows it: "612", "1.9k", "12.8k". Null is a count not measured yet,
 * shown as a dash, never as 0.
 */
export const formatTokens = (count: number | null): string => {
  if (count === null) {
    return '—';
  }
  const size = Math.abs(count);
  if (size < 1_000) {
    return String(Math.round(count));
  }
  const thousands = count / 1_000;
  return `${size < 100_000 ? thousands.toFixed(1).replace(/\.0$/, '') : Math.round(thousands)}k`;
};

/** A change in tokens with its sign: "+270", "−1.2k", "0". */
export const formatTokenDelta = (count: number): string => {
  if (count === 0) {
    return '0';
  }
  return `${count > 0 ? '+' : '−'}${formatTokens(Math.abs(count))}`;
};
