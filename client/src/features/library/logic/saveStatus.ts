import type { SaveStatus } from '@/components/ui/SaveState';

export const saveStatus = (dirty: boolean, saving: boolean, failed: boolean): SaveStatus => {
  if (saving) {
    return 'saving';
  }
  if (failed) {
    return 'error';
  }
  return dirty ? 'unsaved' : 'saved';
};
