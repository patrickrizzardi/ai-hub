import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { cx } from '@/lib/cx';
import { Icon } from '@/components/ui/Icon';
import { SheetRow } from '@/components/ui/SheetRow';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';

import type { ApiError } from '../../library/api/http';
import type { SessionView } from '../api/types';
import { HAND_OFF_HOLD_TIP } from './HandOffControl';
import { RebindAgentDialog } from './RebindAgentDialog';

interface SessionEditControlsProps {
  readonly session: SessionView;
  /** Saves the edit; resolves once the server has answered. */
  readonly onEdit: (edit: {
    title?: string;
    retired?: boolean;
    agentId?: number;
  }) => Promise<unknown>;
  readonly pending: boolean;
  readonly error: ApiError | null;
  /** A hand-off is on its way: Retire waits for it. */
  readonly held?: boolean;
  readonly row?: boolean;
  readonly only?: 'rename' | 'retire';
}

/** What the Retire or Bring back button does, or why it waits. */
const retireTip = (session: SessionView, held: boolean): string => {
  if (held) {
    return HAND_OFF_HOLD_TIP;
  }
  if (session.retired) {
    return session.agentId === null
      ? 'Its agent was deleted: you choose a new one, then the session goes back in the All filter.'
      : 'Puts the session back in the All filter.';
  }
  return 'Moves the session and every agent it dispatched, at any depth, to the Retired filter and out of All; refused while one of them is running. Sending the session a message brings it back, and only it.';
};

const RenameTrigger = ({
  row,
  onOpen,
}: {
  readonly row: boolean;
  readonly onOpen: () => void;
}): ReactElement => (
  <Tooltip content="Give this session a name that says what it is about.">
    {row ? (
      <SheetRow icon={<Icon name="edit" size={18} />} label="Rename" onClick={onOpen} />
    ) : (
      <Button variant="secondary" size="sm" onClick={onOpen}>
        Rename
      </Button>
    )}
  </Tooltip>
);

const RetireTrigger = ({
  session,
  row,
  waiting,
  tip,
  onToggle,
}: {
  readonly session: SessionView;
  readonly row: boolean;
  readonly waiting: boolean;
  readonly tip: string;
  readonly onToggle: () => void;
}): ReactElement => {
  const label = session.retired ? 'Bring back' : 'Retire';
  return (
    <Tooltip content={tip}>
      {row ? (
        <SheetRow
          icon={<Icon name={session.retired ? 'restore' : 'archive'} size={18} />}
          label={label}
          onClick={onToggle}
          {...(waiting ? { 'aria-disabled': true } : {})}
        />
      ) : (
        <Button
          variant="secondary"
          size="sm"
          onClick={onToggle}
          {...(waiting ? { 'aria-disabled': true, className: 'opacity-40' } : {})}
        >
          {label}
        </Button>
      )}
    </Tooltip>
  );
};

/**
 * The session header's rename and retire controls. Rename swaps the title for a field with Save and
 * Cancel; Retire sets the session aside with everything it dispatched (they leave every filter but
 * Retired; a running sub-agent refuses it, and the refusal shows under the buttons) and Bring back
 * undoes it for that session only. Sending the session a message brings it back too, unless its
 * agent was deleted: Bring back then asks for a new agent. A session already handed off keeps only
 * Rename: it is retired for good and its successor carries on, so Bring back would put a second
 * live session beside it.
 */
export const SessionEditControls = ({
  session,
  onEdit,
  pending,
  error,
  held = false,
  row = false,
  only,
}: SessionEditControlsProps): ReactElement => {
  const [draft, setDraft] = useState<string | null>(null);
  const [choosingAgent, setChoosingAgent] = useState(false);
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
  const toggleRetired = (): void => {
    if (held) {
      return;
    }
    if (session.retired && session.agentId === null) {
      setChoosingAgent(true);
      return;
    }
    onEdit({ retired: !session.retired }).catch(() => undefined);
  };
  return (
    <>
      {draft === null ? (
        <>
          {only === 'retire' ? null : (
            <RenameTrigger row={row} onOpen={() => setDraft(session.title ?? '')} />
          )}
          {session.replacedBySessionId === null && only !== 'rename' ? (
            <RetireTrigger
              session={session}
              row={row}
              waiting={pending || held}
              tip={retireTip(session, held)}
              onToggle={toggleRetired}
            />
          ) : null}
          {error === null || only === 'rename' ? null : (
            <span className={cx('w-full text-small text-crit', row && 'px-4 py-2')}>
              {error.message}
            </span>
          )}
          {choosingAgent ? (
            <RebindAgentDialog
              session={session}
              onRebind={async (agentId) => onEdit({ agentId, retired: false })}
              pending={pending}
              error={error}
              onClose={() => setChoosingAgent(false)}
            />
          ) : null}
        </>
      ) : (
        <form
          className={
            row
              ? 'flex w-full flex-wrap items-center gap-1.5 border-t border-line px-4 py-2'
              : 'flex w-full flex-wrap items-center gap-1.5'
          }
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
