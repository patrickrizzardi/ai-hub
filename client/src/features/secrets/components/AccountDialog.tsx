import type { UseMutationResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Combobox } from '@/components/ui/Combobox';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { SealedTokenRow } from '@/components/ui/SealedTokenRow';
import { Switch } from '@/components/ui/Switch';
import { TextInput } from '@/components/ui/TextInput';
import { useNow } from '@/lib/clock';
import type { AccountView } from '@shared/validation/Account';

import type { ApiError } from '../../library/api/http';
import type { Project } from '../../library/api/types';
import type { SessionView } from '../../sessions/api/types';
import type { AccountPatchInput } from '../api/queries';
import {
  useCreateAccount,
  useDeleteAccount,
  useRemoveAccountToken,
  useTestAccount,
  useUpdateAccount,
} from '../api/queries';
import { createProblems, hasProblem, patchProblems } from '../logic/accountProblems';
import { dayMonth, lastUsedLabel, listNames } from '../logic/format';
import type { SessionsRead } from '../logic/accounts';
import { deleteAdvice, liveSessionsOn } from '../logic/accounts';
import {
  FieldError,
  footAlert,
  footMessage,
  Hint,
  issueFor,
  joinNotices,
  TokenField,
  useDeleteFlow,
} from './dialogParts';
import { TestStatus } from './TestStatus';

/*
 * The Claude account dialog: add an account, or edit one. Editing renames it, replaces or removes
 * its token (the account stays), tests the token, picks the projects that run on it, makes it the
 * default, and deletes it from the foot. Save sends only what changed, as one PATCH; the answer is
 * the account's view, swapped in with the projects it moved. The token typed here is forgotten when
 * the dialog closes.
 */

interface AccountDialogProps {
  /** The account to edit; null adds one. */
  readonly account: AccountView | null;
  readonly accounts: ReadonlyArray<AccountView>;
  readonly projects: ReadonlyArray<Project>;
  /** Every session, for the ones running on this account now; or why the page has none yet. */
  readonly sessions: SessionsRead;
  /** Opens with the token field showing, as an account card's Replace token or Add token does. */
  readonly openToken: boolean;
  readonly onClose: () => void;
}

const sameSet = (a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean =>
  a.length === b.length && a.every((id) => b.includes(id));

const sessionNames = (sessions: ReadonlyArray<SessionView>): string =>
  listNames(sessions.map((session) => session.title ?? 'Untitled session'));

/** The sessions running on the account, or why that is not known. */
type Live = ReadonlyArray<SessionView> | 'loading' | 'failed';

const liveOn = (sessions: SessionsRead, accountId: number): Live =>
  typeof sessions === 'string' ? sessions : liveSessionsOn(sessions, accountId);

/** What the dialog says of who is running on the account: never "none" for a list it lacks. */
const unknownLive = (live: 'loading' | 'failed'): string =>
  live === 'loading'
    ? 'The sessions are still loading, so who is running on it is not known yet.'
    : 'The sessions could not be read, so who is running on it could not be checked.';

/** Which account a project runs on now, as the project picker's option says it. */
const onNow = (
  project: Project,
  account: AccountView | null,
  accounts: ReadonlyArray<AccountView>,
): string => {
  if (account !== null && project.accountId === account.id) {
    return 'on this account';
  }
  if (project.accountId === null) {
    return 'on the default';
  }
  return `on ${accounts.find((held) => held.id === project.accountId)?.name ?? 'another account'}`;
};

/** The chip for a project picked to run on the account, with its cross. */
const ProjectChip = ({
  name,
  onRemove,
}: {
  readonly name: string;
  readonly onRemove: () => void;
}): ReactElement => (
  <span className="inline-flex items-center gap-1.5 rounded-chip bg-hover py-1 pr-1 pl-2 text-small leading-none">
    {name}
    <button
      type="button"
      aria-label={`Remove ${name}`}
      onClick={onRemove}
      className="grid size-4 place-items-center rounded-chip border-0 bg-transparent p-0 text-dim hover:text-fg"
    >
      <Icon name="close" size={11} />
    </button>
  </span>
);

/** Who is running on the account, as the remove-token confirm says it. */
const runningLine = (live: Live): string => {
  if (typeof live === 'string') {
    return unknownLive(live);
  }
  if (live.length === 0) {
    return 'No session is running on it now.';
  }
  const one = live.length === 1;
  return `Running on it now: ${sessionNames(live)}. ${one ? 'It finishes' : 'They finish'} the turn ${one ? 'it is' : 'they are'} on.`;
};

/**
 * The confirm before a token is removed: what happens, and who is on the account right now. It
 * takes focus when it opens, on "Keep it" (so a second Enter does not remove), which carries the
 * warning as its description.
 */
const RemoveTokenConfirm = ({
  account,
  live,
  pending,
  onConfirm,
  onCancel,
}: {
  readonly account: AccountView;
  readonly live: Live;
  readonly pending: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}): ReactElement => {
  const warningId = useId();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  const running = runningLine(live);
  return (
    <div
      role="group"
      aria-label="Remove the token"
      className="grid gap-2.5 rounded-control bg-warn-wash px-3 py-2.5 ring-1 ring-warn-hair ring-inset"
    >
      <p id={warningId} role="status" className="m-0 text-ui leading-normal text-fg">
        <b className="font-semibold">Remove the token from {account.name}?</b> The account stays,
        with its name, its projects and its history. Every session on it fails its next turn until a
        token is added again.
      </p>
      <p className="m-0 text-small leading-[1.45] text-dim">{running}</p>
      <span className="flex gap-2">
        <Button
          variant="danger-solid"
          size="sm"
          aria-disabled={pending}
          onClick={() => {
            if (!pending) {
              onConfirm();
            }
          }}
        >
          {pending ? 'Removing…' : 'Remove token'}
        </Button>
        <Button
          ref={keep}
          variant="ghost"
          size="sm"
          aria-describedby={warningId}
          onClick={onCancel}
        >
          Keep it
        </Button>
      </span>
    </div>
  );
};

/** The token's part of the dialog: sealed (replace, remove, test) or missing (add one). */
const TokenSection = ({
  account,
  live,
  removal,
  token,
  onToken,
  replacing,
  onReplacing,
  error,
}: {
  readonly account: AccountView;
  readonly live: Live;
  /** The remove-token write, held by the dialog so its pending state locks the rest. */
  readonly removal: UseMutationResult<AccountView, ApiError, number>;
  readonly token: string;
  readonly onToken: (value: string) => void;
  readonly replacing: boolean;
  readonly onReplacing: (replacing: boolean) => void;
  readonly error: string | null;
}): ReactElement => {
  const test = useTestAccount();
  const hintId = useId();
  const [confirming, setConfirming] = useState(false);
  // said once the token is gone, since the control that held focus is replaced
  const [removedNote, setRemovedNote] = useState('');
  const removeButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // where focus goes when the control that held it is replaced: back to Remove token after "Keep
  // it", onto the empty token field once the token is gone
  const [refocus, setRefocus] = useState<'remove' | 'field' | null>(null);
  const tokenGone = account.token === null;
  useEffect(() => {
    if (refocus === 'remove') {
      removeButton.current?.focus();
      setRefocus(null);
    } else if (refocus === 'field' && tokenGone) {
      // the answer that swaps the account in can land after the confirm closes: wait for the field
      field.current?.focus();
      setRefocus(null);
    }
  }, [refocus, tokenGone]);
  const sealed = account.token;
  // a New token being typed is not the token the Test would ask about
  const typing = replacing && token.trim() !== '';
  const tokenField = (
    <TokenField
      inputRef={field}
      label={sealed === null ? 'Token' : 'New token'}
      value={token}
      onChange={onToken}
      error={error}
      hint={
        <>
          The OAuth token <code className="font-mono">claude setup-token</code> prints. Once saved
          it is sealed: it can be tested or replaced, never shown again.
        </>
      }
    />
  );
  const announcement = (
    <p role="status" className="sr-only">
      {removedNote}
    </p>
  );
  if (sealed === null) {
    return (
      <div className="grid gap-2">
        {announcement}
        <SealedTokenRow
          aria-label="No saved token"
          label="No token: no session can run on this account until one is added"
        />
        {tokenField}
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      {announcement}
      <div className="text-label font-medium text-dim">Token</div>
      <SealedTokenRow
        aria-label="Saved token"
        label={
          <span className="whitespace-nowrap">Sealed · saved {dayMonth(sealed.updatedAt)}</span>
        }
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => onReplacing(!replacing)}>
              {replacing ? 'Keep this token' : 'Replace token'}
            </Button>
            <Button
              ref={removeButton}
              variant="ghost"
              size="sm"
              onClick={() => setConfirming(true)}
            >
              Remove token
            </Button>
          </>
        }
      />
      {confirming ? (
        <RemoveTokenConfirm
          account={account}
          live={live}
          pending={removal.isPending}
          onCancel={() => {
            setRefocus('remove');
            setConfirming(false);
          }}
          onConfirm={() =>
            removal.mutate(account.id, {
              onSuccess: () => {
                setRefocus('field');
                setRemovedNote(`Token removed from ${account.name}. It has no token now.`);
                setConfirming(false);
                onReplacing(false);
              },
            })
          }
        />
      ) : null}
      <FieldError message={footMessage(removal.error)} />
      {replacing ? tokenField : null}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <Button
          variant="secondary"
          size="sm"
          aria-disabled={test.isPending || typing}
          aria-describedby={hintId}
          onClick={() => {
            if (!test.isPending && !typing) {
              test.mutate(account.id);
            }
          }}
        >
          {sealed.testResult === null ? 'Test token' : 'Test again'}
        </Button>
        <span className="text-label leading-none font-medium text-dim">Saved token</span>
        <TestStatus
          token={sealed}
          by="Claude"
          testing={test.isPending}
          failure={test.error === null ? null : footMessage(test.error)}
        />
      </div>
      {typing ? (
        <Hint id={hintId}>Tests the saved token. Save first to test the new one.</Hint>
      ) : (
        <Hint id={hintId}>
          A Test runs one real turn on this account’s plan. The hub keeps the token to itself: it is
          never shown again, and no agent ever holds it.
        </Hint>
      )}
    </div>
  );
};

/** The projects that run on the account, picked in a Combobox whose options say where each runs now. */
const ProjectsField = ({
  account,
  accounts,
  projects,
  picked,
  onPicked,
}: {
  readonly account: AccountView;
  readonly accounts: ReadonlyArray<AccountView>;
  readonly projects: ReadonlyArray<Project>;
  readonly picked: ReadonlyArray<number>;
  readonly onPicked: (picked: ReadonlyArray<number>) => void;
}): ReactElement => {
  const byId = new Map(projects.map((project) => [project.id, project]));
  return (
    <Field
      label="Projects that use it"
      aside={
        <span className="font-mono text-small text-dim">
          {picked.length} of {projects.length}
        </span>
      }
    >
      {(id) => (
        <>
          <Combobox
            id={id}
            aria-label="Projects that use it"
            options={projects.map((project) => ({
              value: String(project.id),
              label: project.name,
              detail: onNow(project, account, accounts),
            }))}
            selected={picked.map(String)}
            onSelect={(value) => {
              const projectId = Number(value);
              onPicked(
                picked.includes(projectId)
                  ? picked.filter((held) => held !== projectId)
                  : [...picked, projectId],
              );
            }}
            chips={picked.map((projectId) => (
              <ProjectChip
                key={projectId}
                name={byId.get(projectId)?.name ?? `Project ${projectId}`}
                onRemove={() => onPicked(picked.filter((held) => held !== projectId))}
              />
            ))}
            placeholder={picked.length === 0 ? 'Pick projects' : ''}
            hint={
              <span className="text-dim">
                A project runs on one account. Picking one here moves it off the account it uses
                now.
              </span>
            }
            emptyText="No projects yet."
          />
          <Hint>
            Projects left out run on the default. Each project’s Credentials section shows the same
            choice.
          </Hint>
        </>
      )}
    </Field>
  );
};

const defaultNow = (accounts: ReadonlyArray<AccountView>): string | null =>
  accounts.find((held) => held.isDefault)?.name ?? null;

/** What the Default switch says under its label. */
const defaultNote = (account: AccountView | null, accounts: ReadonlyArray<AccountView>): string => {
  if (account?.isDefault === true) {
    return 'This is the default: the fallback, and the account for every project without its own. Make another account the default to change it.';
  }
  if (accounts.length === 0) {
    return 'The first account is the default: the account for every project without its own.';
  }
  const current = defaultNow(accounts);
  return `The fallback, and the account for every project without its own.${current === null ? '' : ` ${current} is the default now.`}`;
};

interface AccountDraft {
  readonly name: string;
  readonly makeDefault: boolean;
  readonly picked: ReadonlyArray<number>;
  /** The new token, sent only while its field shows. */
  readonly token: string | null;
}

/**
 * Only what the owner changed, as the PATCH body, judged against `base`: the account as the dialog
 * opened it, never the live copy. A push that moves a project onto the account while the dialog is
 * open must not read as the owner dropping it.
 */
const patchOf = (base: AccountView, draft: AccountDraft): Omit<AccountPatchInput, 'id'> => ({
  ...(draft.name.trim() === base.name ? {} : { name: draft.name.trim() }),
  ...(draft.makeDefault && !base.isDefault ? { makeDefault: true as const } : {}),
  ...(sameSet(draft.picked, base.projectIds) ? {} : { projectIds: draft.picked }),
  ...(draft.token === null || draft.token.trim() === '' ? {} : { token: draft.token }),
});

/** Edit one account. */
const EditAccount = ({
  account,
  accounts,
  projects,
  sessions,
  openToken,
  onClose,
}: AccountDialogProps & { readonly account: AccountView }): ReactElement => {
  const now = useNow();
  const update = useUpdateAccount();
  const remove = useDeleteAccount();
  const removal = useRemoveAccountToken();
  const [base] = useState(account);
  const [name, setName] = useState(account.name);
  const [replacing, setReplacing] = useState(openToken);
  const [token, setToken] = useState('');
  const [picked, setPicked] = useState<ReadonlyArray<number>>(account.projectIds);
  const [makeDefault, setMakeDefault] = useState(false);
  const live = liveOn(sessions, account.id);
  const tokenOpen = replacing || account.token === null;
  const patch = patchOf(base, { name, makeDefault, picked, token: tokenOpen ? token : null });
  const problems = patchProblems(patch);
  const changed = Object.keys(patch).length > 0 && name.trim() !== '' && !hasProblem(problems);
  // any of the dialog's three writes on its way holds the other actions
  const working = update.isPending || remove.isPending || removal.isPending;
  const deletion = useDeleteFlow({
    thing: account.name,
    pending: remove.isPending,
    locked: update.isPending || removal.isPending,
    error: remove.error,
    adviceFor: (reason) => deleteAdvice(reason, account.token !== null),
    onDelete: () => remove.mutate(account, { onSuccess: onClose }),
  });
  const save = (): void => {
    if (working) {
      return;
    }
    update.mutate(
      { id: account.id, ...patch },
      {
        onSuccess: () => {
          setToken('');
          onClose();
        },
      },
    );
  };
  const used =
    account.token === null
      ? 'no token'
      : `last used ${lastUsedLabel(account.token.lastUsedAt, now)}`;
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={account.name}
      description={`Model access · ${used}`}
      busy={working}
      footer={
        <>
          {deletion.button}
          <Button variant="ghost" disabled={working} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!changed} aria-disabled={working} onClick={save}>
            {update.isPending ? 'Saving…' : 'Save account'}
          </Button>
        </>
      }
      notice={joinNotices(
        deletion.notice,
        footAlert(problems.other ?? footMessage(update.error, ['name', 'token'])),
        footAlert(footMessage(remove.error)),
      )}
    >
      <Field label="Name">
        {(id) => (
          <>
            <TextInput id={id} value={name} onChange={(event) => setName(event.target.value)} />
            <FieldError message={problems.name ?? issueFor(update.error, 'name')} />
            <Hint>Any name you like. Lists and project pages show it.</Hint>
          </>
        )}
      </Field>
      <TokenSection
        account={account}
        live={live}
        removal={removal}
        token={token}
        onToken={setToken}
        replacing={replacing}
        onReplacing={(next) => {
          setReplacing(next);
          setToken('');
        }}
        error={problems.token ?? issueFor(update.error, 'token')}
      />
      <ProjectsField
        account={account}
        accounts={accounts}
        projects={projects}
        picked={picked}
        onPicked={setPicked}
      />
      <div className="grid gap-[7px]">
        <div className="text-label font-medium text-dim">Default</div>
        <div className="rounded-control bg-bg ring-1 ring-line ring-inset">
          <Switch
            checked={account.isDefault || makeDefault}
            disabled={account.isDefault}
            onCheckedChange={setMakeDefault}
            label="Make this the default"
            description={defaultNote(account, accounts)}
          />
        </div>
      </div>
      <div className="grid gap-1">
        <div className="text-label font-medium text-dim">Sessions on it now</div>
        <p className="m-0 text-small leading-[1.45] text-dim">
          {typeof live === 'string' ? unknownLive(live) : null}
          {typeof live !== 'string' && live.length === 0 ? 'None running.' : null}
          {typeof live !== 'string' && live.length > 0 ? sessionNames(live) : null}
        </p>
      </div>
    </Dialog>
  );
};

/** Add an account: a name, its token (it can come later), and whether it is the default. */
const AddAccount = ({ accounts, onClose }: AccountDialogProps): ReactElement => {
  const create = useCreateAccount();
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const first = accounts.length === 0;
  const [makeDefault, setMakeDefault] = useState(first);
  const body = {
    name: name.trim(),
    ...(token.trim() === '' ? {} : { token }),
    makeDefault: first || makeDefault,
  };
  const problems = createProblems(body);
  const refused = name.trim() === '' || hasProblem(problems);
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title="Add a Claude account"
      description="Model access · the sessions of every project it is picked for run on it."
      busy={create.isPending}
      footer={
        <>
          <Button variant="ghost" disabled={create.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={refused}
            aria-disabled={create.isPending}
            onClick={() => {
              if (create.isPending) {
                return;
              }
              create.mutate(body, { onSuccess: onClose });
            }}
          >
            {create.isPending ? 'Saving…' : 'Save account'}
          </Button>
        </>
      }
      notice={footAlert(problems.other ?? footMessage(create.error, ['name', 'token']))}
    >
      <Field label="Name">
        {(id) => (
          <>
            <TextInput
              id={id}
              value={name}
              placeholder="Claude · Work"
              onChange={(event) => setName(event.target.value)}
            />
            <FieldError
              message={(name === '' ? null : problems.name) ?? issueFor(create.error, 'name')}
            />
            <Hint>Any name you like. Lists and project pages show it.</Hint>
          </>
        )}
      </Field>
      <TokenField
        label="Token"
        optional
        value={token}
        onChange={setToken}
        error={problems.token ?? issueFor(create.error, 'token')}
        hint={
          <>
            The OAuth token <code className="font-mono">claude setup-token</code> prints. Without
            one the account is saved, and no session runs on it until a token is added.
          </>
        }
      />
      <div className="rounded-control bg-bg ring-1 ring-line ring-inset">
        <Switch
          checked={first || makeDefault}
          disabled={first}
          onCheckedChange={setMakeDefault}
          label="Make this the default"
          description={defaultNote(null, accounts)}
        />
      </div>
    </Dialog>
  );
};

export const AccountDialog = (props: AccountDialogProps): ReactElement =>
  props.account === null ? (
    <AddAccount {...props} />
  ) : (
    <EditAccount {...props} account={props.account} />
  );
