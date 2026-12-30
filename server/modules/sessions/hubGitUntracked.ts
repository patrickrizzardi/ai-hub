import type { Fence } from './hubGitContext';

const LISTED_UNTRACKED = 50;

export const untrackedText = (paths: Array<string>, fence: Fence): string => {
  const listed = paths.slice(0, LISTED_UNTRACKED).map(fence).join(', ');
  const more =
    paths.length > LISTED_UNTRACKED ? ` and ${paths.length - LISTED_UNTRACKED} more` : '';
  return `${paths.length} untracked ${paths.length === 1 ? 'file' : 'files'} not named in paths (${listed}${more})`;
};
