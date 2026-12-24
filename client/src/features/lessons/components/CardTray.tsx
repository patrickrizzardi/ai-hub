import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';

import { cardsWord } from '../logic/words';

interface TrayCard {
  readonly cardId: number;
  readonly project: string;
}

interface TrayFailure {
  readonly lessonId: number;
  readonly reason: string;
}

export interface TrayState {
  readonly cards: ReadonlyArray<TrayCard>;
  readonly failures: ReadonlyArray<TrayFailure>;
  readonly lastTried: number;
}

const cardNumbersText = (cards: ReadonlyArray<TrayCard>): string =>
  cards.map((card) => `#${card.cardId}`).join(' ');

export const CardTray = ({
  tray,
  retrying,
  onRetry,
  onDismiss,
}: {
  readonly tray: TrayState;
  readonly retrying: boolean;
  readonly onRetry: () => void;
  readonly onDismiss: () => void;
}): ReactElement => {
  const failed = tray.failures.length;
  const lastMade = tray.lastTried - failed;
  return (
    <section
      aria-label={failed > 0 ? 'Cards made, some failed' : 'Cards made this visit'}
      className="grid gap-2 rounded-control border border-acc-hair bg-acc-wash px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <strong className="text-ui leading-normal font-semibold">
          {failed > 0
            ? `${lastMade} of ${tray.lastTried} cards made · ${failed} failed`
            : `${cardsWord(tray.cards.length)} made this visit`}
        </strong>
        <span className="text-label leading-normal text-dim">
          {failed > 0
            ? 'Each card is in its plan’s project.'
            : 'Paste the numbers into a new session to have them worked.'}
        </span>
        <div className="ml-auto flex gap-2">
          {tray.cards.length === 0 ? null : (
            <CopyButton
              text={cardNumbersText(tray.cards)}
              variant="secondary"
              idleWord={failed > 0 ? `Copy ${tray.cards.length} card numbers` : 'Copy card numbers'}
              className="min-h-7 max-sm:min-h-10"
            />
          )}
          {failed > 0 ? (
            <Button
              size="sm"
              variant="warn-outline"
              className="min-h-7 max-sm:min-h-10"
              aria-disabled={retrying}
              onClick={() => (retrying ? undefined : onRetry())}
            >
              Retry {failed}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="min-h-7 max-sm:min-h-10"
              onClick={onDismiss}
            >
              Dismiss
            </Button>
          )}
        </div>
      </div>
      <ul aria-label="Card numbers" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {tray.cards.map((card) => (
          <li
            key={card.cardId}
            className="inline-flex items-center gap-1.5 rounded-chip border border-line-strong bg-surface-2 px-[7px] py-[5px] font-mono text-label leading-none font-medium text-fg"
          >
            #{card.cardId}{' '}
            <em className="font-sans text-small leading-none font-normal text-dim not-italic">
              {card.project}
            </em>
          </li>
        ))}
        {tray.failures.map((failure) => (
          <li
            key={failure.lessonId}
            className="inline-flex items-center gap-1.5 rounded-chip border border-crit-edge bg-surface-2 px-[7px] py-[5px] font-mono text-label leading-none font-medium text-crit"
          >
            #{failure.lessonId} not made
          </li>
        ))}
      </ul>
      {failed > 0 ? (
        <ul className="m-0 grid list-none gap-1 p-0 text-label leading-normal text-prose">
          {tray.failures.map((failure) => (
            <li key={failure.lessonId} className="grid grid-cols-[16px_minmax(0,1fr)] gap-1.5">
              <span aria-hidden="true" className="text-crit">
                ✕
              </span>
              <span>
                Lesson #{failure.lessonId}: {failure.reason}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
};
