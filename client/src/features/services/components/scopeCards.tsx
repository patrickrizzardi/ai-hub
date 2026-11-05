import type { ReactElement } from 'react';

import type { AttachmentScope } from '@shared/validation/ServiceAttachment';

import { CardTitle } from '@/components/ui/SegmentedControl';
import { cx } from '@/lib/cx';

/*
 * The two scopes as cards (docs/mockups/services/AttachDialog, EditAttachment): the attach dialog's
 * choice, and the edit dialog's read-only pair. A service with no databases (Dragonfly) has no
 * scope to choose, so neither dialog shows them for it.
 */

const description = 'text-small leading-[1.4] text-dim [[aria-checked=true]_&]:text-prose';

interface ScopeCard {
  readonly value: AttachmentScope;
  readonly title: string;
  readonly text: string;
}

const scopeCards = (projectName: string): ReadonlyArray<ScopeCard> => [
  {
    value: 'project',
    title: 'For the project',
    text: `One set of databases that every ${projectName} session shares.`,
  },
  {
    value: 'session',
    title: 'Per session',
    text: 'Each session gets its own copies, named with the session, so parallel agents don’t collide. They start empty (the project’s own migrations run in each), stay between the session’s turns, and are dropped when it is retired or moves to another project.',
  },
];

/** The scope choice's segments: each card's name, which draws the check when chosen, and what it means. */
export const scopeSegments = (
  projectName: string,
): Array<{ value: AttachmentScope; title: string; label: ReactElement }> =>
  scopeCards(projectName).map((card) => ({
    value: card.value,
    title: card.title,
    label: <span className={description}>{card.text}</span>,
  }));

/** The line under the choice: what can never change once attached. */
export const fixedOnceAttached =
  'The service, version and scope are fixed once attached: changing one means attaching again and removing this attachment, which deletes its data (the confirmation says what goes).';

/**
 * The edit dialog's scope: the two cards as the attach dialog draws them, the attachment's own
 * marked and neither pressable, read as a term and its value.
 */
export const ScopeFact = ({
  projectName,
  scope,
}: {
  readonly projectName: string;
  readonly scope: AttachmentScope;
}): ReactElement => (
  <dl className="m-0 grid content-start gap-[7px]">
    <dt className="text-label font-medium text-dim">Scope</dt>
    <dd className="m-0 grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
      {scopeCards(projectName).map((card) => {
        const on = card.value === scope;
        return (
          <div
            key={card.value}
            aria-hidden={on ? undefined : true}
            className={cx(
              'grid content-start justify-items-start gap-1 rounded-control p-2.5 ring-1 ring-inset',
              on ? 'bg-acc-soft ring-acc' : 'bg-surface ring-line',
            )}
          >
            <CardTitle title={card.title} on={on} />
            <span className={cx('text-small leading-[1.4]', on ? 'text-prose' : 'text-dim')}>
              {card.text}
            </span>
          </div>
        );
      })}
    </dd>
  </dl>
);
