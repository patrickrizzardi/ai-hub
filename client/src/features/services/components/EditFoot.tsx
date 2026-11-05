import type { ReactElement, ReactNode } from 'react';
import { useEffect, useRef } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';

import { Button } from '@/components/ui/Button';

import { Hint, joinNotices } from '../../secrets/components/dialogParts';
import { listNames, plural } from '../../secrets/logic/format';
import type { ServicesRefusal } from '../logic/refusals';
import { BlockedButton } from './BlockedButton';
import { RefusalNotice } from './RefusalNotice';

/*
 * The edit dialog's foot (docs/mockups/services/EditAttachment): Remove with its two-step confirm,
 * and the notices under the buttons. Each confirm moves focus off the button that asked, onto the
 * safe choice, and names its warning as that choice's description, so a second Enter or a double
 * click never confirms what the first press only asked about.
 */

/** The ids the confirms' warnings carry, for the safe choice beside each to name. */
export interface WarningIds {
  readonly remove: string;
  readonly drop: string;
}

const blockedReason = (attachment: AttachmentView): string => {
  const names = attachment.sessionsUsing.map(({ name }) => name);
  const many = names.length > 1;
  return `${plural(names.length, `${attachment.projectName} session`)} ${many ? 'are' : 'is'} using it: ${listNames(names)}. Remove it when ${many ? 'they end' : 'it ends'}.`;
};

const mono = 'font-mono';

/** Scratch databases, said so the owner knows which: the ones its tests make, `<name>_*`. */
const scratchOf = (databases: ReadonlyArray<string>): ReactNode => (
  <>
    the scratch databases its tests make (
    {databases.map((name, index) => (
      <span key={name}>
        {index === 0 ? '' : ', '}
        <span className={mono}>{name}_*</span>
      </span>
    ))}
    )
  </>
);

/** What Remove takes with it, for the confirm: the databases, the user, the variables, the instance. */
const goneLine = (attachment: AttachmentView): ReactNode => {
  const own = attachment.isolation === 'instance-per-project';
  const { databases } = attachment;
  return (
    <>
      <b className="font-semibold">
        Remove {attachment.label} {attachment.version} from {attachment.projectName}?
      </b>{' '}
      {databases.length === 0 ? (
        'It removes'
      ) : (
        <>
          It drops the {databases.length === 1 ? 'database' : 'databases'}{' '}
          <span className={mono}>{databases.join(', ')}</span>, {scratchOf(databases)}
          {attachment.scope === 'session' ? ' and every session’s copies' : ''}, and removes
        </>
      )}{' '}
      the user <span className={mono}>{attachment.user}</span> and the{' '}
      {plural(attachment.env.length, 'variable')} it gives.{' '}
      {own
        ? `${attachment.projectName}’s own ${attachment.label} instance goes too, with its container and volume. `
        : ''}
      Every {attachment.projectName} session loses them. This can’t be undone.
    </>
  );
};

/** The footer's left side: Remove, blocked with its reason, or the two-step confirm. */
export const RemoveControl = ({
  attachment,
  asking,
  pending,
  warningId,
  onAsk,
  onKeep,
  onRemove,
}: {
  readonly attachment: AttachmentView;
  readonly asking: boolean;
  readonly pending: boolean;
  readonly warningId: string;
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
          align="start"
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
        key="confirm-remove"
        variant="danger"
        aria-disabled={pending}
        onClick={() => {
          if (!pending) {
            onRemove();
          }
        }}
      >
        {pending ? 'Removing…' : `Remove ${attachment.label} ${attachment.version}`}
      </Button>
      <Button
        ref={keep}
        variant="ghost"
        aria-disabled={pending}
        aria-describedby={warningId}
        onClick={() => {
          if (!pending) {
            onKeep();
          }
        }}
      >
        Keep it
      </Button>
    </span>
  );
};

/**
 * While a removal waits: a shared instance that is not running is started first to drop what the
 * attachment made, which can take a while (a project's own instance goes whole, with nothing to
 * start). A failure shows only in this dialog, so closing it is said to hide one.
 */
const removingLine = (attachment: AttachmentView): string => {
  const starts =
    attachment.isolation === 'shared-instance' && attachment.instance.state !== 'running';
  return `${starts ? `Starting ${attachment.label} ${attachment.version} to drop what the attachment made. This can take a minute. ` : ''}If the removal fails, the reason shows here; closing this lets the hub carry on but hides it.`;
};

/**
 * The warnings and refusals under the buttons, each its own line: what Remove would take, what Save
 * would drop, the hub's refusals, and why Remove is blocked. The Dialog leaves its notice slot out
 * when there is none.
 */
export const EditNotices = ({
  attachment,
  ids,
  removing,
  dropping,
  droppingVariables,
  refusal,
  removeRefusal,
}: {
  readonly attachment: AttachmentView;
  readonly ids: WarningIds;
  readonly removing: boolean;
  /** The databases Save is about to drop, once the owner asked; empty before. */
  readonly dropping: ReadonlyArray<string>;
  /** The variables the same save removes that carried one of them. */
  readonly droppingVariables: ReadonlyArray<string>;
  readonly refusal: ServicesRefusal | null;
  readonly removeRefusal: ServicesRefusal | null;
}): ReactElement | undefined => {
  const where = `${attachment.label} ${attachment.version}`;
  const sessions = attachment.sessionsUsing.length;
  return joinNotices(
    removing ? (
      <p id={ids.remove} className="m-0 text-small leading-[1.45] text-warn">
        {goneLine(attachment)}
      </p>
    ) : null,
    dropping.length === 0 ? null : (
      <p id={ids.drop} className="m-0 text-small leading-[1.45] text-warn">
        <b className="font-semibold">
          Saving drops {listNames(dropping)} on {where}.
        </b>{' '}
        Each goes with {scratchOf(dropping)}
        {attachment.scope === 'session' ? ' and every session’s copy' : ''}
        {droppingVariables.length === 0 ? '' : `, and ${listNames(droppingVariables)} with them`},
        and nothing brings it back. This can’t be undone.
      </p>
    ),
    refusal === null ? null : <RefusalNotice refusal={refusal} />,
    removeRefusal === null ? null : <RefusalNotice refusal={removeRefusal} />,
    sessions === 0 ? null : (
      <Hint>
        <span className="text-warn">Remove is blocked. {blockedReason(attachment)}</span>
      </Hint>
    ),
  );
};

/**
 * The result lines, for the dialog's live status region: the removal on its way, what a save
 * dropped, and a draft about to be discarded. `savedId` names the Saved line, for Done to describe.
 */
export const EditStatus = ({
  attachment,
  removePending,
  dropped,
  savedId,
  discarding,
}: {
  readonly attachment: AttachmentView;
  readonly removePending: boolean;
  readonly dropped: ReadonlyArray<string> | null;
  readonly savedId: string;
  /** The owner closed with changes: one more close discards them. */
  readonly discarding: boolean;
}): ReactElement | undefined =>
  joinNotices(
    removePending ? (
      <p className="m-0 text-small leading-[1.45] text-dim">{removingLine(attachment)}</p>
    ) : null,
    dropped === null ? null : (
      <p id={savedId} className="m-0 text-small leading-[1.45] text-ok">
        <b className="font-semibold">Saved.</b> Dropped {listNames(dropped)} on {attachment.label}{' '}
        {attachment.version}.
      </p>
    ),
    discarding ? (
      <p className="m-0 text-small leading-[1.45] text-warn">
        Your changes are not saved. Close again to discard them, or Save.
      </p>
    ) : null,
  );
