import type { ReactElement, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { useNow } from '@/lib/clock';

import { Hint, joinNotices } from '../../secrets/components/dialogParts';
import { dayMonth, listNames, plural } from '../../secrets/logic/format';
import { useDetach, useEditAttachment } from '../api/attachments';
import { useAllAttachments } from '../api/queries';
import type { EditDraft } from '../logic/edit';
import { carriersOf, emptyDraft, hasChanges, patchOf, placeRefusals } from '../logic/edit';
import { instanceSummary } from '../logic/instances';
import type { ServicesRefusal } from '../logic/refusals';
import { isWholeRefusal, readRefusal } from '../logic/refusals';
import { AttachmentFailure } from './AttachmentFailure';
import { BlockedButton } from './BlockedButton';
import { EditDatabases } from './EditDatabases';
import { EditVariables } from './EditVariables';
import { InstanceBadge } from './InstanceBadge';
import { RefusalNotice } from './RefusalNotice';
import { scopeSegments } from './scopeCards';

/*
 * "Postgres 16 in Storefront" (docs/mockups/services/EditAttachment): what an attachment is, and
 * the few things about it that can change. The service, version and scope are fixed (to change one,
 * attach again, then remove this one), so they are shown and not edited. Databases and variables are
 * edited in one draft and saved together (PATCH /service-attachments/:id): a database marked for
 * removal is confirmed first, with what goes, and the answer's `dropped` list is shown after. Remove
 * is blocked, with the sessions' names, while a session holds the instance, and otherwise asks
 * first with the databases it drops. The attachment is read from the cache as it stands, so a push
 * while the dialog is open (a session starting, a failure recorded) shows at once.
 */

const FIELD_PATH = /^(?:rename|add|addDatabases|removeDatabases)\.\d+/;

/** The read-only facts at the top: service, version and the instance's state. */
const Facts = ({ attachment }: { readonly attachment: AttachmentView }): ReactElement => {
  const now = useNow();
  const summary = instanceSummary(
    attachment.instance,
    attachment.sessionsUsing.map(({ name }) => name),
    now,
  );
  return (
    <dl className="m-0 grid grid-cols-[auto_auto_minmax(0,auto)] justify-start gap-x-7 gap-y-1 text-label leading-[1.3] max-sm:grid-cols-1 max-sm:gap-x-0 max-sm:gap-y-2.5">
      <div className="grid gap-1 max-sm:flex max-sm:items-center max-sm:gap-3">
        <dt className="text-dim max-sm:w-16">Service</dt>
        <dd className="m-0">{attachment.label}</dd>
      </div>
      <div className="grid gap-1 max-sm:flex max-sm:items-center max-sm:gap-3">
        <dt className="text-dim max-sm:w-16">Version</dt>
        <dd className="m-0 font-mono text-acc-2">{attachment.version}</dd>
      </div>
      <div className="grid gap-1 max-sm:flex max-sm:items-center max-sm:gap-3">
        <dt className="text-dim max-sm:w-16">Instance</dt>
        <dd className="m-0 flex flex-wrap items-center gap-1.5">
          <InstanceBadge badge={summary.badge} />
          <span className="text-dim">{summary.line}</span>
        </dd>
      </div>
    </dl>
  );
};

/** The two scopes as the attach dialog draws them, with the attachment's own marked and neither pressable. */
const ScopeTiles = ({ attachment }: { readonly attachment: AttachmentView }): ReactElement => (
  <Field label="Scope">
    {() => (
      <div
        role="radiogroup"
        aria-label="Scope"
        aria-disabled="true"
        className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2"
      >
        {scopeSegments(attachment.projectName).map((segment) => {
          const on = segment.value === attachment.scope;
          return (
            <div
              key={segment.value}
              role="radio"
              aria-checked={on}
              aria-disabled="true"
              className={`grid content-start justify-items-start gap-1 rounded-control p-2.5 text-left ring-1 ring-inset ${
                on ? 'bg-acc-soft ring-acc' : 'bg-surface ring-line'
              }`}
            >
              {segment.label}
            </div>
          );
        })}
      </div>
    )}
  </Field>
);

const blockedReason = (attachment: AttachmentView): string => {
  const names = attachment.sessionsUsing.map(({ name }) => name);
  const many = names.length > 1;
  return `${plural(names.length, `${attachment.projectName} session`)} ${many ? 'are' : 'is'} using it: ${listNames(names)}. Remove it when ${many ? 'they end' : 'it ends'}.`;
};

/** What Remove takes with it, for the confirm: the databases, the user and the variables. */
const goneLine = (attachment: AttachmentView): ReactNode => {
  const shared = attachment.isolation === 'shared-instance';
  return (
    <>
      <b className="font-semibold">
        Remove {attachment.label} {attachment.version} from {attachment.projectName}?
      </b>{' '}
      {attachment.databases.length === 0 ? (
        <>It drops {attachment.user} and the instance’s data</>
      ) : (
        <>
          It drops the {attachment.databases.length === 1 ? 'database' : 'databases'}{' '}
          <span className="font-mono">{attachment.databases.join(', ')}</span> with their scratch
          databases{shared ? ' and revokes the user’s access' : ''}
        </>
      )}
      , the user <span className="font-mono">{attachment.user}</span> and the{' '}
      {plural(attachment.env.length, 'variable')} it gives, every {attachment.projectName} session
      loses them. This can’t be undone.
    </>
  );
};

/** The footer's left side: Remove, blocked with its reason, or the two-step confirm. */
const RemoveControl = ({
  attachment,
  asking,
  pending,
  onAsk,
  onKeep,
  onRemove,
}: {
  readonly attachment: AttachmentView;
  readonly asking: boolean;
  readonly pending: boolean;
  readonly onAsk: () => void;
  readonly onKeep: () => void;
  readonly onRemove: () => void;
}): ReactElement => {
  const keep = useRef<HTMLButtonElement>(null);
  const remove = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  // each swap replaces the button that held focus: asking lands on Keep (never on the button that
  // removes), keeping lands back on Remove
  useEffect(() => {
    if (asking) {
      keep.current?.focus();
    } else if (wasAsking.current) {
      remove.current?.focus();
    }
    wasAsking.current = asking;
  }, [asking]);
  if (attachment.sessionsUsing.length > 0) {
    return (
      <span className="mr-auto flex">
        <BlockedButton
          name={`Remove ${attachment.label} ${attachment.version}`}
          reason={blockedReason(attachment)}
          size="md"
        >
          Remove
        </BlockedButton>
      </span>
    );
  }
  if (!asking) {
    return (
      <Button ref={remove} variant="danger" className="mr-auto" onClick={onAsk}>
        Remove
      </Button>
    );
  }
  return (
    <span className="mr-auto flex max-w-full flex-wrap gap-2">
      <Button
        variant="danger-solid"
        aria-disabled={pending}
        onClick={() => {
          if (!pending) {
            onRemove();
          }
        }}
      >
        {pending ? 'Removing…' : `Remove ${attachment.label} ${attachment.version}`}
      </Button>
      <Button ref={keep} variant="ghost" disabled={pending} onClick={onKeep}>
        Keep it
      </Button>
    </span>
  );
};

/**
 * The notices under the buttons, each its own line: what Remove would take, what Save would drop,
 * what a save did drop, the hub's refusals, and why Remove is blocked. The Dialog leaves its notice
 * slot out when there is none.
 */
const EditNotices = ({
  attachment,
  removing,
  dropping,
  dropped,
  refusal,
  removeRefusal,
}: {
  readonly attachment: AttachmentView;
  readonly removing: boolean;
  /** The databases Save is about to drop, once the owner asked; empty before. */
  readonly dropping: ReadonlyArray<string>;
  readonly dropped: ReadonlyArray<string> | null;
  readonly refusal: ServicesRefusal | null;
  readonly removeRefusal: ServicesRefusal | null;
}): ReactElement | undefined => {
  const where = `${attachment.label} ${attachment.version}`;
  const sessions = attachment.sessionsUsing.length;
  return joinNotices(
    removing ? (
      <p role="status" className="m-0 text-small leading-[1.45] text-warn">
        {goneLine(attachment)}
      </p>
    ) : null,
    dropping.length === 0 ? null : (
      <p role="status" className="m-0 text-small leading-[1.45] text-warn">
        <b className="font-semibold">
          Saving drops {listNames(dropping)} on {where}.
        </b>{' '}
        Each goes with its scratch databases
        {attachment.scope === 'session' ? ' and every session’s copy' : ''}, and nothing brings it
        back. This can’t be undone.
      </p>
    ),
    dropped === null ? null : (
      <p role="status" className="m-0 text-small leading-[1.45] text-ok">
        <b className="font-semibold">Saved.</b> Dropped {listNames(dropped)} on {where}.
      </p>
    ),
    refusal === null ? null : <RefusalNotice refusal={refusal} />,
    removeRefusal === null ? null : <RefusalNotice refusal={removeRefusal} />,
    sessions === 0 ? null : (
      <Hint>
        <span className="text-warn">
          Remove is blocked while a session is using it:{' '}
          {plural(sessions, `${attachment.projectName} session`)} {sessions === 1 ? 'is' : 'are'}{' '}
          running now.
        </span>
      </Hint>
    ),
  );
};

interface BodyProps {
  readonly attachment: AttachmentView;
  readonly draft: EditDraft;
  readonly onChange: (draft: EditDraft) => void;
  readonly placed: ReturnType<typeof placeRefusals>;
}

const EditBody = ({ attachment, draft, onChange, placed }: BodyProps): ReactElement => (
  <>
    <AttachmentFailure attachment={attachment} boxed />
    <Facts attachment={attachment} />
    <Hint>
      The service, version and scope are fixed. To change one, attach again, then remove this one.
    </Hint>
    {attachment.databases.length === 0 ? null : (
      <EditDatabases attachment={attachment} draft={draft} placed={placed} onChange={onChange} />
    )}
    <ScopeTiles attachment={attachment} />
    <EditVariables attachment={attachment} draft={draft} placed={placed} onChange={onChange} />
  </>
);

/** The attachment as the cache holds it, and the dialog that edits it. Closes when it is gone. */
export const EditAttachment = ({
  attachmentId,
  onClose,
}: {
  readonly attachmentId: number;
  readonly onClose: () => void;
}): ReactElement | null => {
  const attachments = useAllAttachments();
  const attachment = attachments.data?.find((row) => row.id === attachmentId);
  const gone = attachments.data !== undefined && attachment === undefined;
  useEffect(() => {
    if (gone) {
      onClose();
    }
  }, [gone, onClose]);
  return attachment === undefined ? null : <EditDialog attachment={attachment} onClose={onClose} />;
};

const EditDialog = ({
  attachment,
  onClose,
}: {
  readonly attachment: AttachmentView;
  readonly onClose: () => void;
}): ReactElement => {
  const edit = useEditAttachment();
  const detach = useDetach();
  const [draft, setDraftState] = useState<EditDraft>(emptyDraft);
  const [confirmDrop, setConfirmDrop] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [dropped, setDropped] = useState<ReadonlyArray<string> | null>(null);
  const built = patchOf(attachment, draft);
  const refusal = readRefusal(edit.error);
  const placed = placeRefusals(built, draft, refusal?.fields ?? new Map());
  const busy = edit.isPending || detach.isPending;
  // a change to the draft starts the confirm and the last answer over
  const setDraft = (next: EditDraft): void => {
    edit.reset();
    setConfirmDrop(false);
    setDropped(null);
    setDraftState(next);
  };
  const dropping = draft.removedDatabases;
  const carried = dropping.some((name) => carriersOf(attachment, draft, name).length > 0);
  const ready = hasChanges(attachment, draft) && !carried;
  const save = (): void => {
    if (!ready || busy) {
      return;
    }
    if (dropping.length > 0 && !confirmDrop) {
      setConfirmDrop(true);
      return;
    }
    edit.mutate(
      { id: attachment.id, patch: built.patch },
      {
        onSuccess: (result) => {
          setDraftState(emptyDraft);
          setConfirmDrop(false);
          if (result.dropped.length === 0) {
            onClose();
          } else {
            setDropped(result.dropped);
          }
        },
        // a refusal asks again before the next drop, since what the hub knows may have changed
        onError: () => setConfirmDrop(false),
      },
    );
  };
  const whole =
    refusal !== null && isWholeRefusal(refusal, (path) => FIELD_PATH.test(path)) ? refusal : null;
  const scopeText = attachment.scope === 'session' ? 'per session' : 'for the project';
  const madeText = attachment.failure === null ? 'databases made' : 'databases not made';
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={`${attachment.label} ${attachment.version} in ${attachment.projectName}`}
      description={`Attached ${dayMonth(attachment.createdAt)} · ${scopeText} · ${madeText}`}
      busy={busy}
      footer={
        <>
          <RemoveControl
            attachment={attachment}
            asking={removing}
            pending={detach.isPending}
            onAsk={() => setRemoving(true)}
            onKeep={() => {
              detach.reset();
              setRemoving(false);
            }}
            onRemove={() => detach.mutate(attachment.id, { onSuccess: onClose })}
          />
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {dropped === null ? 'Cancel' : 'Done'}
          </Button>
          {confirmDrop ? (
            <Button variant="danger-solid" aria-disabled={busy} onClick={save}>
              {edit.isPending ? 'Saving…' : `Drop ${listNames(dropping)} and save`}
            </Button>
          ) : (
            <Button disabled={!ready} aria-disabled={busy} onClick={save}>
              {edit.isPending ? 'Saving…' : 'Save'}
            </Button>
          )}
        </>
      }
      notice={
        <EditNotices
          attachment={attachment}
          removing={removing}
          dropping={confirmDrop ? dropping : []}
          dropped={dropped}
          refusal={whole}
          removeRefusal={readRefusal(detach.error)}
        />
      }
    >
      <EditBody attachment={attachment} draft={draft} onChange={setDraft} placed={placed} />
    </Dialog>
  );
};
