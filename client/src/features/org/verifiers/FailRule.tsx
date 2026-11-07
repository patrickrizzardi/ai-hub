import type { ReactElement } from 'react';

import { VERIFY_FAIL_LIMIT } from '@shared/validation/Board';

const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];

const countWord = (count: number): string => words[count] ?? String(count);

/**
 * What happens once a card has failed verification VERIFY_FAIL_LIMIT times (board/verify.ts): the
 * same purple rule on the Org page's Verifiers view and the Plan tab's Verifiers part.
 */
export const FailRule = (): ReactElement => (
  <p className="m-0 flex items-start gap-2.5 rounded-control bg-[color-mix(in_srgb,var(--color-st-needs-review)_9%,transparent)] px-3 py-2.5 text-ui leading-normal text-prose shadow-[inset_2px_0_0_var(--color-st-needs-review)]">
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width={15}
      height={15}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="mt-0.5 flex-none text-st-needs-review"
    >
      <path d="M8 13.5V3" />
      <path d="M4 7l4-4 4 4" />
    </svg>
    <span>
      <b className="font-medium text-fg">
        {countWord(VERIFY_FAIL_LIMIT)} failed verifications and the card stops going back to its
        worker:
      </b>{' '}
      its leader fixes it or escalates it, one lead at a time, until it lands in your Inbox.
    </span>
  </p>
);
