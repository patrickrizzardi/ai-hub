import type { MergeApproval } from '../../../shared/validation/Project';

const MEANING: Record<MergeApproval, { label: string; meaning: string }> = {
  always: {
    label: 'Always ask me',
    meaning: "Every merge of this pull request waits for the owner's approval.",
  },
  gated: {
    label: 'Ask only for one-way doors',
    meaning:
      'A merge the hub judges a two-way door, with its checks and proof passing, goes through; one-way doors, and every merge in a project not yet ready for this, wait for the owner.',
  },
  never: {
    label: 'Never ask me',
    meaning:
      'The hub merges this pull request without asking the owner once its checks pass and every front-end path it touches is driven; a one-way door is not held for the owner.',
  },
};

export const mergeSettingLine = (merge: MergeApproval): string =>
  `Merge setting: ${MEANING[merge].label}. ${MEANING[merge].meaning}`;
