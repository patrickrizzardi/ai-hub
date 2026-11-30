import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';

import type { ApiError } from '../../library/api/http';
import type { SessionView } from '../api/types';
import { HAND_OFF_HOLD_TIP } from './HandOffControl';

interface SessionEditControlsProps {
  readonly session: SessionView;
  /** Saves the edit; resolves once the server has answered. */
  readonly onEdit: (edit: { title?: string; retired?: boolean }) => Promise<unknown>;
  readonly pending: boolean;
  readonly error: ApiError | null;
  /** A hand-off is on its way: Retire waits for it. */
  readonly held?: boolean;
}

/** What the Retire or Bring back button does, or why it waits. */
const retireTip = (session: SessionView, held: boolean): string => {
  if (held) {
    return HAND_OFF_HOLD_TIP;
  }
  return session.retired
    ? 'Puts the session back in the All filter.'
    : 'Moves the session and every agent it dispatched, at any depth, to the Retired filter and out of All; refused while one of them is running. Sending the session a message brings it back, and only it.';
};

/**
 * The session header's rename and retire controls. Rename swaps the title for a field with Save and
 * Cancel; Retire sets the session aside with everything it dispatched (they leave every filter but
 * Retired; a running sub-agent refuses it, and the refusal shows under the buttons) and Bring back
 * undoes it for that session only. Sending the session a message brings it back too. A session already handed off keeps only
 * Rename: it is retired for good and its successor carries on, so Bring back would put a second
 * live session beside it.
 */
export const SessionEditControls = ({
  session,
  onEdit,
  pending,
  error,
  held = false,
}: SessionEditControlsProps): ReactElement => {
  const [draft, setDraft] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    if (draft === null || pending) {
      return;
    }
    try {
      await onEdit({ title: draft });
      setDraft(null);
    } catch {
      // the refusal shows in `error`, and the field stays open with what was typed
    }
  };
  return (
    <>
      {draft === null ? (
        <>
          <Tooltip content="Give this session a name that says what it is about.">
            <Button variant="secondary" size="sm" onClick={() => setDraft(session.title ?? '')}>
              Rename
            </Button>
          </Tooltip>
          {session.replacedBySessionId === null ? (
            <Tooltip content={retireTip(session, held)}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (!held) {
                    onEdit({ retired: !session.retired }).catch(() => undefined);
                  }
                }}
                {...(pending || held ? { 'aria-disabled': true, className: 'opacity-40' } : {})}
              >
                {session.retired ? 'Bring back' : 'Retire'}
              </Button>
            </Tooltip>
          ) : null}
          {error === null ? null : (
            <span className="w-full text-small text-crit">{error.message}</span>
          )}
        </>
      ) : (
        <form
          className="flex w-full flex-wrap items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            save().catch(() => undefined);
          }}
        >
          <TextInput
            aria-label="Session name"
            value={draft}
            autoFocus
            maxLength={200}
            className="min-w-0 flex-1"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setDraft(null);
              }
            }}
          />
          <Button type="submit" size="sm" {...(pending ? { 'aria-disabled': true } : {})}>
            Save
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
            Cancel
          </Button>
          {error === null ? null : (
            <span className="w-full text-small text-crit">{error.message}</span>
          )}
        </form>
      )}
    </>
  );
};
