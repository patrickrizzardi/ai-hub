import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Spinner } from '@/components/ui/Spinner';
import { StatusDot } from '@/components/ui/StatusDot';
import { TextArea } from '@/components/ui/TextArea';
import { Tooltip } from '@/components/ui/Tooltip';
import { useNow } from '@/lib/clock';

import type { ApiError } from '../../library/api/http';
import { useHandOver, useHandoverReceivers } from '../api/queries';
import type { HandoverReceiver, HandoverReceivers, SessionView } from '../api/types';
import { clockOf } from '../logic/present';

const noReceivers =
  'No session of an agent above this one is open. Start one first (for example a chief of staff session), then hand this over.';

/** The receiver's state and how long it has been that way: "Working · 2m", "Idle · 3h ago". */
const stateLine = (
  receiver: HandoverReceiver,
  row: SessionView | undefined,
  now: number,
): string => {
  const state = receiver.state === 'idle' ? 'Idle' : 'Working';
  const clock = row === undefined ? '' : clockOf({ ...row, state: receiver.state }, now);
  return clock === '' ? state : `${state} · ${clock}`;
};

const receiverSegment = (
  receiver: HandoverReceiver,
  row: SessionView | undefined,
  now: number,
): { value: string; label: ReactElement; tip: string } => ({
  value: receiver.sessionId,
  tip: `The session “${receiver.title ?? 'Untitled session'}”. This session reports to it once handed over, and it sees your note, not this conversation.`,
  label: (
    <>
      <StatusDot
        status={receiver.state === 'idle' ? 'idle' : 'ok'}
        label={receiver.state === 'idle' ? 'idle' : 'working'}
        pulse={false}
      />
      <b className="text-row font-medium">{receiver.agentName}</b>
      <span className="ml-auto text-small font-normal whitespace-nowrap text-dim">
        {stateLine(receiver, row, now)}
      </span>
    </>
  ),
});

interface Blocking {
  readonly receivers: UseQueryResult<HandoverReceivers, ApiError>;
  readonly receiver: HandoverReceiver | undefined;
  readonly note: string;
  readonly sending: boolean;
}

/** Why Hand over cannot go yet, in the words its tooltip shows; null when it can. */
const blockedReason = ({ receivers, receiver, note, sending }: Blocking): string | null => {
  if (receivers.error !== null) {
    return receivers.error.message;
  }
  if (receivers.isSuccess && receiver === undefined) {
    return noReceivers;
  }
  if (receiver === undefined) {
    return 'Still looking for open sessions above this one…';
  }
  if (note.trim() === '') {
    return 'Write the note first: the agent is told it and nothing else of this conversation.';
  }
  return sending ? 'Handing the session over…' : null;
};

/** The receivers as a radio group; while loading a spinner, and in place of it why there is none. */
const ReceiverChoice = ({
  receivers,
  chosen,
  known,
  onPick,
}: {
  readonly receivers: UseQueryResult<HandoverReceivers, ApiError>;
  readonly chosen: HandoverReceiver | undefined;
  readonly known: ReadonlyArray<SessionView>;
  readonly onPick: (sessionId: string) => void;
}): ReactElement => {
  const now = useNow();
  if (receivers.error !== null) {
    return (
      <InlineNotice tone="warn" boxed>
        {receivers.error.message}
      </InlineNotice>
    );
  }
  if (!receivers.isSuccess) {
    return <Spinner label="Looking for open sessions above this one" />;
  }
  if (chosen === undefined) {
    return <InlineNotice boxed>{noReceivers}</InlineNotice>;
  }
  return (
    <SegmentedControl
      look="rows"
      aria-label="Receiver"
      value={chosen.sessionId}
      onValueChange={onPick}
      segments={receivers.data.receivers.map((candidate) =>
        receiverSegment(
          candidate,
          known.find((row) => row.id === candidate.sessionId),
          now,
        ),
      )}
    />
  );
};

interface HandoverDialogProps {
  /** The session being handed over. */
  readonly session: SessionView;
  /** Every session the page knows, so a receiver's row can say how long it has been in its state. */
  readonly known: ReadonlyArray<SessionView>;
  readonly onClose: () => void;
}

/**
 * The hand-over dialog: pick one of the open sessions above this one, write the note the agent
 * is told, and hand over. Mounted only while open, so each opening starts with an empty note and
 * a fresh list of receivers. A refusal shows its reason under the buttons and leaves the choice
 * and the note as they were; a hand-over that lands closes it.
 */
export const HandoverDialog = ({ session, known, onClose }: HandoverDialogProps): ReactElement => {
  const receivers = useHandoverReceivers(session.id);
  const handOver = useHandOver();
  const [picked, setPicked] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const list = receivers.data?.receivers ?? [];
  // the newest receiver is the default; a pick that has left the list falls back to it
  const receiver = list.find((candidate) => candidate.sessionId === picked) ?? list[0];

  const blocked = blockedReason({
    receivers,
    receiver,
    note,
    sending: handOver.isPending,
  });

  const submit = (): void => {
    if (blocked === null && receiver !== undefined) {
      // no callback here: the row the answer swaps in closes the dialog (HandoverControls)
      handOver.mutate({ sessionId: session.id, toSessionId: receiver.sessionId, note });
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={`Hand ${session.title ?? 'this session'} to…`}
      description="Only agents with a delegate line down to this one in the org chart are listed. The agent you pick sees your note, not this conversation."
      footer={
        <>
          <Tooltip content="Closes this without handing anything over. The note is dropped.">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
          </Tooltip>
          <Tooltip
            content={
              blocked ??
              `Hands the session over and sends your note to ${receiver?.agentName ?? 'the agent'}.`
            }
          >
            <Button
              onClick={submit}
              {...(blocked === null ? {} : { 'aria-disabled': true, className: 'opacity-40' })}
            >
              Hand over
            </Button>
          </Tooltip>
        </>
      }
      notice={
        handOver.error === null ? undefined : (
          <InlineNotice tone="warn" boxed>
            {handOver.error.message}
          </InlineNotice>
        )
      }
    >
      <div className="grid gap-[7px]">
        <Tooltip content="The open session that takes this one over. It can see, message, pause and stop it from then on.">
          <span tabIndex={0} className="w-fit cursor-help text-label font-medium text-dim">
            Receiver
          </span>
        </Tooltip>
        <ReceiverChoice receivers={receivers} chosen={receiver} known={known} onPick={setPicked} />
      </div>
      <Field
        label={`Note to ${receiver?.agentName ?? 'the agent'}`}
        labelTip="What the agent is told. It sees this note and nothing else of the conversation, so say where things stand and what you want it to do."
      >
        {(controlId) => (
          <TextArea
            id={controlId}
            prose
            minHeight={84}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        )}
      </Field>
    </Dialog>
  );
};
