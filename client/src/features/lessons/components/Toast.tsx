import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';

export interface ToastMessage {
  readonly text: string;
  readonly undo: (() => void) | null;
}

export const Toast = ({
  toast,
  onDismiss,
}: {
  readonly toast: ToastMessage;
  readonly onDismiss: () => void;
}): ReactElement => (
  <div
    role="status"
    className="fixed bottom-[calc(56px+16px)] left-1/2 z-40 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-3 rounded-control border border-line-strong bg-tip py-2 pr-2 pl-3 text-ui leading-normal max-sm:bottom-[calc(104px+16px)]"
  >
    <span>{toast.text}</span>
    {toast.undo === null ? null : (
      <Button
        size="sm"
        variant="secondary"
        className="min-h-7 max-sm:min-h-10"
        onClick={() => {
          toast.undo?.();
          onDismiss();
        }}
      >
        Undo
      </Button>
    )}
    <button
      type="button"
      aria-label="Dismiss"
      className="size-6 cursor-pointer border-0 bg-transparent text-dim max-sm:size-11"
      onClick={onDismiss}
    >
      ✕
    </button>
  </div>
);
