import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';

import type { ApiError } from '../../library/api/http';
import type { SessionView } from '../api/types';

interface SessionEditControlsProps {
  readonly session: SessionView;
  /** Saves the edit; resolves once the server has answered. */
  readonly onEdit: (edit: { title?: string; retired?: boolean }) => Promise<unknown>;
  readonly pending: boolean;
  readonly error: ApiError | null;
}

/**
 * The session header's rename and retire controls. Rename swaps the title for a field with Save and
 * Cancel; Retire sets the session aside (it leaves every filter but Retired) and Bring back undoes
 * it. Sending the session a message brings it back too.
 */
export const SessionEditControls = ({
  session,
  onEdit,
  pending,
  error,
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
          <Tooltip
            content={
              session.retired
                ? 'Puts the session back in the All filter.'
                : 'Moves the session to the Retired filter and out of All. Sending it a message brings it back.'
            }
          >
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                onEdit({ retired: !session.retired }).catch(() => undefined);
              }}
              {...(pending ? { 'aria-disabled': true, className: 'opacity-40' } : {})}
            >
              {session.retired ? 'Bring back' : 'Retire'}
            </Button>
          </Tooltip>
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
