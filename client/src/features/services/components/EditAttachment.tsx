import type { ReactElement, RefObject } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { useNow } from '@/lib/clock';
import { changeThenFocus, namedIn } from '@/lib/focus';

import { Hint } from '../../secrets/components/dialogParts';
import { dayMonth, listNames } from '../../secrets/logic/format';
import { useDetach, useEditAttachment } from '../api/attachments';
import { useAllAttachments } from '../api/queries';
import type { EditDraft } from '../logic/edit';
import { carriersOf, emptyDraft, hasChanges, patchOf, placeRefusals } from '../logic/edit';
import { instanceSummary } from '../logic/instances';
import { isWholeRefusal, readRefusal } from '../logic/refusals';
import { AttachmentFailure } from './AttachmentFailure';
import { EditDatabases } from './EditDatabases';
import { EditVariables, variableInputLabel } from './EditVariables';
import { InstanceBadge } from './InstanceBadge';
import { EditNotices, EditStatus, RemoveControl } from './EditFoot';
import { fixedOnceAttached, ScopeFact } from './scopeCards';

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
          <InstanceBadge badge={summary.badge} repeated={summary.badgeRepeated} />
          <span className="text-dim">{summary.line}</span>
        </dd>
      </div>
    </dl>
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
    {/* a service with no databases (Dragonfly) has no scope to fix */}
    <Hint>
      {attachment.databases.length === 0
        ? 'The service and version are fixed once attached: changing one means attaching again and removing this attachment.'
        : fixedOnceAttached}
    </Hint>
    {attachment.databases.length === 0 ? null : (
      <EditDatabases attachment={attachment} draft={draft} placed={placed} onChange={onChange} />
    )}
    {/* a service with no databases (Dragonfly) has no scope to show */}
    {attachment.databases.length === 0 ? null : (
      <ScopeFact projectName={attachment.projectName} scope={attachment.scope} />
    )}
    <EditVariables attachment={attachment} draft={draft} placed={placed} onChange={onChange} />
  </>
);

/** The attachment as the cache holds it, and the dialog that edits it. Closes when it is gone. */
export const EditAttachment = ({
  attachmentId,
  variableId,
  onClose,
}: {
  readonly attachmentId: number;
  /** The variable a Secrets row was clicked for: the dialog opens on its name. */
  readonly variableId?: number;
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
  if (attachment !== undefined) {
    return (
      <EditDialog
        attachment={attachment}
        {...(variableId === undefined ? {} : { variableId })}
        onClose={onClose}
      />
    );
  }
  if (gone) {
    return null;
  }
  // the list is still on its way, or could not be read: the click opened something either way
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title="Attachment"
      footer={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      {attachments.isError ? (
        <p role="alert" className="m-0 text-ui text-crit">
          The attachment could not be loaded: {attachments.error.message}
        </p>
      ) : (
        <Hint>Loading the attachment…</Hint>
      )}
    </Dialog>
  );
};

/**
 * The edit's save: Save, or once a database is marked for removal, a first press that asks (focus
 * moves to Cancel, which names the warning) and a new button that drops and saves. A refusal puts
 * Save back in its place, and focus with it.
 */
const useEditSave = (
  attachment: AttachmentView,
  onClose: () => void,
  cancel: RefObject<HTMLButtonElement | null>,
  saveButton: RefObject<HTMLButtonElement | null>,
): {
  readonly draft: EditDraft;
  readonly setDraft: (draft: EditDraft) => void;
  readonly confirmDrop: boolean;
  readonly dropped: ReadonlyArray<string> | null;
  readonly built: ReturnType<typeof patchOf>;
  readonly ready: boolean;
  readonly save: (busy: boolean) => void;
  readonly edit: ReturnType<typeof useEditAttachment>;
} => {
  const edit = useEditAttachment();
  const [draft, setDraftState] = useState<EditDraft>(emptyDraft);
  const [confirmDrop, setConfirmDrop] = useState(false);
  const [dropped, setDropped] = useState<ReadonlyArray<string> | null>(null);
  const built = patchOf(attachment, draft);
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
  const save = (busy: boolean): void => {
    if (!ready || busy) {
      return;
    }
    if (dropping.length > 0 && !confirmDrop) {
      // the button that asked is replaced by the one that drops: focus goes to the safe choice
      changeThenFocus(
        () => setConfirmDrop(true),
        () => cancel.current,
      );
      return;
    }
    edit.mutate(
      { id: attachment.id, patch: built.patch },
      {
        onSuccess: (result) => {
          if (result.dropped.length === 0) {
            onClose();
            return;
          }
          // Save has nothing left to save and goes quiet: focus moves to Done
          changeThenFocus(
            () => {
              setDraftState(emptyDraft);
              setConfirmDrop(false);
              setDropped(result.dropped);
            },
            () => cancel.current,
          );
        },
        // a refusal asks again before the next drop, since what the hub knows may have changed;
        // the drop button that held focus is replaced by Save
        onError: () =>
          changeThenFocus(
            () => setConfirmDrop(false),
            () => saveButton.current,
          ),
      },
    );
  };
  return { draft, setDraft, confirmDrop, dropped, built, ready, save, edit };
};

/** The description's last words: whether the user or the databases were made, or are wiped. */
const madeText = (attachment: AttachmentView): string => {
  // a service with no databases (Dragonfly) makes only a user
  const made = attachment.databases.length === 0 ? 'user' : 'databases';
  if (attachment.failure !== null) {
    return `${made} not made`;
  }
  return attachment.instance.wipedAt === null
    ? `${made} made`
    : 'data wiped, made again at the next start';
};

/** The variables the draft removes that carry a database it drops: they go in the same save. */
const droppingVariables = (attachment: AttachmentView, draft: EditDraft): Array<string> =>
  attachment.env
    .filter(
      (entry) =>
        draft.removedVariables.includes(entry.id) &&
        entry.database !== null &&
        draft.removedDatabases.includes(entry.database),
    )
    .map((entry) => entry.envName);

const EditDialog = ({
  attachment,
  variableId,
  onClose,
}: {
  readonly attachment: AttachmentView;
  readonly variableId?: number;
  readonly onClose: () => void;
}): ReactElement => {
  const clicked = attachment.env.find((entry) => entry.id === variableId);
  const cancel = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const ids = { remove: useId(), drop: useId() };
  const savedId = useId();
  const editSave = useEditSave(attachment, onClose, cancel, saveButton);
  const { draft, confirmDrop, dropped, built, ready, edit } = editSave;
  const detach = useDetach();
  const [removing, setRemoving] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  // the discard prompt is about the draft it saw: a change or a save asks again before the next close
  const setDraft = (next: EditDraft): void => {
    setDiscarding(false);
    editSave.setDraft(next);
  };
  const save = (pending: boolean): void => {
    setDiscarding(false);
    editSave.save(pending);
  };
  const refusal = readRefusal(edit.error);
  const placed = placeRefusals(built, draft, refusal?.fields ?? new Map());
  const busy = edit.isPending || detach.isPending;
  // a refusal that names fields shows at them; one that failed after a drop also says, in the
  // foot, what happened to the data
  const whole =
    refusal !== null &&
    (refusal.code === 'editFailed' || isWholeRefusal(refusal, (path) => FIELD_PATH.test(path)))
      ? refusal
      : null;
  // a draft with changes asks once before Cancel or Escape throws it away
  const close = (): void => {
    if (hasChanges(attachment, draft) && !discarding && !busy) {
      setDiscarding(true);
      return;
    }
    onClose();
  };
  const scopeText = attachment.scope === 'session' ? 'per session' : 'for the project';
  let doneDescribes: string | undefined = undefined;
  if (confirmDrop) {
    doneDescribes = ids.drop;
  } else if (dropped !== null) {
    doneDescribes = savedId;
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : close())}
      title={`${attachment.label} ${attachment.version} in ${attachment.projectName}`}
      description={`Attached ${dayMonth(attachment.createdAt)} · ${scopeText} · ${madeText(attachment)}`}
      busy={edit.isPending}
      focusFirstField
      {...(clicked === undefined
        ? {}
        : { focusOn: (body: HTMLElement) => namedIn(body, variableInputLabel(clicked)) })}
      footer={
        <>
          <RemoveControl
            attachment={attachment}
            asking={removing}
            pending={detach.isPending}
            warningId={ids.remove}
            onAsk={() => setRemoving(true)}
            onKeep={() => {
              detach.reset();
              setRemoving(false);
            }}
            onRemove={() => detach.mutate(attachment.id, { onSuccess: onClose })}
          />
          <Button
            ref={cancel}
            variant="ghost"
            aria-disabled={edit.isPending}
            aria-describedby={doneDescribes}
            onClick={() => {
              if (!edit.isPending) {
                close();
              }
            }}
          >
            {dropped === null ? 'Cancel' : 'Done'}
          </Button>
          {confirmDrop ? (
            <Button
              key="confirm-drop"
              variant="danger"
              aria-disabled={busy}
              onClick={() => save(busy)}
            >
              {edit.isPending ? 'Saving…' : `Drop ${listNames(draft.removedDatabases)} and save`}
            </Button>
          ) : (
            <Button
              ref={saveButton}
              key="save"
              disabled={!ready && !busy}
              aria-disabled={busy}
              onClick={() => save(busy)}
            >
              {edit.isPending ? 'Saving…' : 'Save'}
            </Button>
          )}
        </>
      }
      notice={
        <EditNotices
          attachment={attachment}
          ids={ids}
          removing={removing}
          dropping={confirmDrop ? draft.removedDatabases : []}
          droppingVariables={confirmDrop ? droppingVariables(attachment, draft) : []}
          refusal={whole}
          removeRefusal={readRefusal(detach.error)}
        />
      }
      status={
        <EditStatus
          attachment={attachment}
          removePending={detach.isPending}
          dropped={dropped}
          savedId={savedId}
          discarding={discarding && hasChanges(attachment, draft)}
        />
      }
    >
      <EditBody attachment={attachment} draft={draft} onChange={setDraft} placed={placed} />
    </Dialog>
  );
};
