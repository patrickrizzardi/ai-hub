const MILLION = 1_000_000;
const THOUSAND = 1000;

export const sizeLabel = (tokens: number): string => {
  if (tokens % MILLION === 0) {
    return `${tokens / MILLION}M`;
  }
  if (tokens % THOUSAND === 0) {
    return `${tokens / THOUSAND}k`;
  }
  return tokens.toLocaleString('en-US');
};

const typedSize = /^(\d[\d,]*)\s*([kKmM]?)$/;

export const parseSize = (text: string): number | null => {
  const match = typedSize.exec(text.trim());
  if (match === null) {
    return null;
  }
  const [, digits = '', suffix = ''] = match;
  const unit = { '': 1, k: THOUSAND, m: MILLION }[suffix.toLowerCase()] ?? 1;
  const tokens = Number(digits.replaceAll(',', '')) * unit;
  return Number.isSafeInteger(tokens) ? tokens : null;
};

const EXAMPLE_STEPS_PAST_LAST = 3;

export const reminderExample = (levels: ReadonlyArray<number>, everyTokens: number): string => {
  const last = levels.at(-1);
  if (last === undefined) {
    return 'no reminders are sent';
  }
  const sizes = levels.map(sizeLabel);
  if (everyTokens === 0) {
    return `${sizes.join(', ')}, then no more`;
  }
  const after = Array.from(
    { length: EXAMPLE_STEPS_PAST_LAST },
    (_, step) => last + everyTokens * (step + 1),
  ).map(sizeLabel);
  return `${[...sizes, ...after].join(', ')}…`;
};
