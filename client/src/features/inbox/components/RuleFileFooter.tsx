import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';

const actionButton = 'max-[760px]:flex-1 max-[760px]:py-[13px]';

/**
 * The two actions of an unimportable-rule card, pinned under the detail. Dismiss closes the card and
 * imports nothing; Fix and import writes the corrected fields to the file and imports the rule. Fix
 * and import is `aria-disabled` while it cannot go (so it stays focusable and the hint beside it
 * says why), and both are held while a request is on its way.
 */
export const RuleFileFooter = ({
  hint,
  canFix,
  busy,
  onDismiss,
  onFix,
}: {
  readonly hint: string;
  readonly canFix: boolean;
  /** The request on its way, if one is: both actions are held while it is. */
  readonly busy: 'fix' | 'dismiss' | null;
  readonly onDismiss: () => void;
  readonly onFix: () => void;
}): ReactElement => (
  <footer className="flex flex-none flex-wrap items-center justify-end gap-x-2.5 gap-y-2 border-t border-line-solid bg-region px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))] max-[760px]:px-4">
    <span
      id="rule-fix-hint"
      className="min-w-[220px] flex-1 text-label text-dim max-[760px]:basis-full"
    >
      {hint}
    </span>
    <Button
      variant="secondary"
      disabled={busy !== null}
      onClick={onDismiss}
      className={actionButton}
    >
      Dismiss
    </Button>
    <Button
      aria-disabled={!canFix || busy !== null}
      aria-describedby="rule-fix-hint"
      onClick={() => {
        if (canFix && busy === null) {
          onFix();
        }
      }}
      className={actionButton}
    >
      {busy === 'fix' ? 'Fixing and importing…' : 'Fix and import'}
    </Button>
  </footer>
);
