import type { ReactElement } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { assertNever } from '@/lib/assertNever';
import { plural } from '@/lib/plural';

import type { BulkNotice } from '../logic/bulkRetire';
import type { BulkPhase } from '../useBulkRetireFlow';

const UndoButton = ({
  label,
  undoing,
  onUndo,
}: {
  readonly label: string;
  readonly undoing: boolean;
  readonly onUndo: () => void;
}): ReactElement => (
  <Button
    variant="ghost"
    aria-disabled={undoing}
    onClick={() => {
      if (!undoing) {
        onUndo();
      }
    }}
    className="max-sm:min-h-10"
  >
    {undoing ? (
      <>
        <Spinner size={14} label="Bringing back" className="[&_circle]:stroke-current" />
        Bringing back…
      </>
    ) : (
      <>
        <Icon name="restore" size={14} />
        {label}
      </>
    )}
  </Button>
);

const DismissButton = ({ onDismiss }: { readonly onDismiss: () => void }): ReactElement => (
  <Button
    variant="ghost"
    iconOnly
    aria-label="Dismiss"
    onClick={onDismiss}
    className="max-sm:min-h-10 max-sm:w-10"
  >
    <Icon name="close" size={13} />
  </Button>
);

const itIs = (count: number): string => (count === 1 ? 'It is' : 'They are');

export const SessionBulkNotice = ({
  notice,
  phase,
  selecting,
  titleOf,
  onUndo,
  onDismiss,
}: {
  readonly notice: BulkNotice;
  readonly phase: BulkPhase;
  readonly selecting: boolean;
  readonly titleOf: (sessionId: string) => string;
  readonly onUndo: () => void;
  readonly onDismiss: () => void;
}): ReactElement => {
  const undoing = phase === 'undoing';
  const dismiss = <DismissButton onDismiss={onDismiss} />;
  const margin = 'mx-2 mb-1.5';
  switch (notice.kind) {
    case 'retired':
      return (
        <div className={margin}>
          <Banner
            tone="ok"
            compact
            actions={
              <>
                <UndoButton label="Undo" undoing={undoing} onUndo={onUndo} />
                {dismiss}
              </>
            }
          >
            <b>Retired {plural(notice.count, 'session')}.</b> {itIs(notice.count)} under Retired
            now; Undo brings {notice.count === 1 ? 'it' : 'them'} back.
          </Banner>
        </div>
      );
    case 'broughtBack':
      return (
        <div className={margin}>
          <Banner tone="ok" compact actions={dismiss}>
            <b>Brought back {plural(notice.count, 'session')}.</b> {itIs(notice.count)} in All
            again. Agents they dispatched stay retired, as with Bring back.
          </Banner>
        </div>
      );
    case 'undoFailed':
      return (
        <div className={margin}>
          <Banner
            tone="crit"
            compact
            role="alert"
            actions={
              <>
                <UndoButton label="Try again" undoing={undoing} onUndo={onUndo} />
                {dismiss}
              </>
            }
          >
            <b>Not brought back.</b> {notice.message ?? 'The hub didn’t answer.'}{' '}
            {plural(notice.count, 'session stays', 'sessions stay')} under Retired.
          </Banner>
        </div>
      );
    case 'partial':
      return (
        <div className={margin}>
          <Banner
            tone="warn"
            compact
            role="alert"
            actions={
              <>
                {notice.count > 0 ? (
                  <UndoButton label={`Undo ${notice.count}`} undoing={undoing} onUndo={onUndo} />
                ) : null}
                {dismiss}
              </>
            }
          >
            <b>
              {notice.count} of {notice.count + notice.refused.length} retired ·{' '}
              {notice.refused.length} not retired.
            </b>{' '}
            {selecting ? 'Still ticked below:' : 'Not retired:'}
            <ul className="mt-1 list-disc pl-3.5">
              {notice.refused.map((refusal) => (
                <li key={refusal.sessionId} className="mt-1 [overflow-wrap:anywhere]">
                  “{titleOf(refusal.sessionId)}”: {refusal.reason}
                </li>
              ))}
            </ul>
          </Banner>
        </div>
      );
    case 'notRetired':
      return (
        <div className={margin}>
          <Banner tone="crit" compact role="alert" actions={dismiss}>
            <b>Not retired.</b> {notice.message ?? 'The hub didn’t answer, so nothing changed.'}{' '}
            Your {plural(notice.count, 'tick is', 'ticks are')} kept: press Retire to try again.
          </Banner>
        </div>
      );
    default:
      return assertNever(notice);
  }
};
