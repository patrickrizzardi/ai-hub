import type { MergeApproval } from '@shared/validation/Project';

export const mergeChoices: ReadonlyArray<{
  readonly value: MergeApproval;
  readonly label: string;
  readonly note: string;
}> = [
  { value: 'always', label: 'Always ask me', note: 'Every merge waits for your approval.' },
  {
    value: 'gated',
    label: 'Ask only for one-way doors',
    note: 'A merge the hub judges a two-way door, with its checks and proof passing, goes through. One-way doors, and every merge in a project not yet ready for this, wait for you.',
  },
  {
    value: 'never',
    label: 'Never ask me',
    note: 'Every merge runs without asking you, once its checks pass.',
  },
];
