import type { HubSuggestionView } from '@shared/validation/HubSuggestion';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import type { Project } from '../../library/api/types';

/*
 * The one-line receipt a made or archived suggestion leaves where its card was
 * (docs/mockups/lessons-page-redesign.html): green, with a View link to the card it became. On a
 * phone it drops the quoted title and shortens the link.
 */

/** What the owner just did with a suggestion; the card behind the receipt is the suggestion itself. */
export type Receipt =
  | { readonly kind: 'filed'; readonly taskId: number | null; readonly projectId: number | null }
  | { readonly kind: 'archived' };

export const SuggestionReceipt = ({
  suggestion,
  receipt,
  projects,
}: {
  readonly suggestion: HubSuggestionView;
  readonly receipt: Receipt;
  readonly projects: ReadonlyArray<Project> | undefined;
}): ReactElement => {
  const project =
    receipt.kind === 'filed' && receipt.projectId !== null
      ? (projects?.find((one) => one.id === receipt.projectId)?.name ??
        `project ${receipt.projectId}`)
      : null;
  return (
    <div
      role="status"
      className="flex items-center gap-2.5 rounded-control bg-ok-wash px-4 py-[11px] text-ui leading-[1.4] ring-1 ring-ok-edge ring-inset max-[720px]:px-3.5"
    >
      <span aria-hidden="true" className="font-semibold text-ok">
        ✓
      </span>
      <span className="min-w-0 flex-1 text-prose">
        {receipt.kind === 'filed' ? 'Filed ' : 'Archived'}
        <span className="break-words max-[720px]:hidden">
          {receipt.kind === 'filed' ? '' : ' '}&ldquo;{suggestion.title}&rdquo;{' '}
        </span>
        {receipt.kind === 'filed' ? (
          <>
            as{' '}
            <b className="font-medium text-fg">
              {receipt.taskId === null ? 'a card' : `Card #${receipt.taskId}`}
              {project === null ? null : ` on ${project}`}
            </b>
          </>
        ) : null}
      </span>
      {receipt.kind === 'filed' && receipt.taskId !== null ? (
        <Link
          to={`/board?card=${receipt.taskId}`}
          className="flex-none text-acc no-underline hover:text-acc-2 max-[720px]:py-2"
        >
          View<span className="max-[720px]:hidden"> card</span>
        </Link>
      ) : null}
    </div>
  );
};
