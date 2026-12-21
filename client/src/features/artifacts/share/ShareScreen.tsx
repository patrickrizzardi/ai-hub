import type { ReactElement, ReactNode } from 'react';

import { Icon } from '@/components/ui/Icon';

export const ShareScreen = ({
  onBack,
  children,
}: {
  readonly onBack: () => void;
  readonly children: ReactNode;
}): ReactElement => (
  <div
    role="dialog"
    aria-label="Share"
    className="fixed inset-0 z-30 flex flex-col overflow-auto bg-rail"
  >
    <div className="sticky top-0 z-10 flex h-12 flex-none items-center gap-1.5 border-b border-line-solid bg-rail pr-2 pl-1">
      <button
        type="button"
        aria-label="Back to the page"
        onClick={onBack}
        className="grid size-11 cursor-pointer place-items-center rounded-control border-0 bg-transparent text-dim hover:bg-surface-2 hover:text-fg"
      >
        <Icon name="left" size={16} />
      </button>
      <h2 className="m-0 text-body font-semibold">Share</h2>
    </div>
    {children}
  </div>
);
