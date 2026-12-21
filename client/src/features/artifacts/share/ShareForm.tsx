import type { ReactElement, ReactNode } from 'react';
import { useId, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { ChipInput } from '@/components/ui/ChipInput';
import { Icon } from '@/components/ui/Icon';
import { Select } from '@/components/ui/Select';
import { Spinner } from '@/components/ui/Spinner';
import { TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';
import { useNow } from '@/lib/clock';

import type { ArtifactShare } from './api';
import { useCreateShare, usePatchShare } from './api';
import { ChoiceRow } from './ChoiceRow';
import type { ExpiryChoice } from './logic/expiry';
import { clockTime, dayStamp, expiresAtOf, expiryOptions, longStamp } from './logic/expiry';
import type { ShareDraft, ShareIssue } from './logic/draft';
import { createBodyOf, draftIssues, isEmail, patchBodyOf, startDraft } from './logic/draft';
import { ShareNotice } from './ShareNotice';

export interface ShareArtifact {
  readonly id: string;
  readonly title: string;
  readonly latestVersion: number;
  readonly versions: ReadonlyArray<{ readonly version: number; readonly createdAt: string }>;
}

interface ShareFormProps {
  readonly artifact: ShareArtifact;
  readonly share: ArtifactShare | null;
  readonly savedAt: Date | null;
  readonly onSaved: () => void;
}

const FIELD_IDS = {
  access: 'share-access',
  emails: 'share-emails',
  expiry: 'share-expiry',
} as const;

const Legend = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <legend className="mb-1.5 p-0 text-label font-medium text-fg">{children}</legend>
);

const versionLabel = (entry: { version: number; createdAt: string }): string => {
  const at = new Date(entry.createdAt);
  return `v${entry.version} · ${dayStamp(at)}, ${clockTime(at)}`;
};

const ExpiryLine = ({
  draft,
  now,
  invalid,
}: {
  readonly draft: ShareDraft;
  readonly now: number;
  readonly invalid: boolean;
}): ReactElement => {
  const expiresAt = expiresAtOf(draft.expiry, draft.expiryDate, now);
  let text = 'Pick a date and time.';
  if (expiresAt === null) {
    text = 'Never expires';
  } else if (expiresAt !== undefined) {
    text = `Expires ${longStamp(new Date(expiresAt))}`;
  }
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 text-small',
        invalid ? 'text-warn' : 'text-prose',
      )}
    >
      <Icon name="clock" size={13} className={invalid ? 'text-warn' : 'text-dim'} />
      {text}
    </span>
  );
};

const MarksSection = (): ReactElement => (
  <fieldset className="m-0 min-w-0 border-0 p-0">
    <Legend>Marks on the page</Legend>
    <div className="flex flex-wrap gap-1.5">
      <ChoiceRow
        name="share-marks"
        value="hidden"
        checked
        onChoose={() => undefined}
        compact
        title="Hidden"
      />
      <ChoiceRow
        name="share-marks"
        value="see"
        checked={false}
        onChoose={() => undefined}
        disabled
        later
        compact
        title={
          <>
            Viewers see them
            <span className="rounded-chip bg-surface-3 px-1.5 py-[3px] text-micro font-medium text-prose">
              Later
            </span>
          </>
        }
      />
      <ChoiceRow
        name="share-marks"
        value="add"
        checked={false}
        onChoose={() => undefined}
        disabled
        later
        compact
        title={
          <>
            Viewers add them
            <span className="rounded-chip bg-surface-3 px-1.5 py-[3px] text-micro font-medium text-prose">
              Later
            </span>
          </>
        }
      />
    </div>
    <p className="mt-1.5 mb-0 text-small leading-normal text-dim">
      Your marks never show on a shared page yet. Showing them, and letting viewers mark up, come in
      a later release.
    </p>
  </fieldset>
);

const IssueSummary = ({ issues }: { readonly issues: ReadonlyArray<ShareIssue> }): ReactElement => (
  <ShareNotice
    tone="crit"
    role="alert"
    lead={`${issues.length} ${issues.length === 1 ? 'thing' : 'things'} to fix before saving:`}
  >
    {issues.map((issue) => (
      <button
        key={issue.field}
        type="button"
        onClick={() => document.getElementById(FIELD_IDS[issue.field])?.focus()}
        className="mr-2 cursor-pointer border-0 bg-transparent p-0 text-left text-fg underline"
      >
        {issue.message}
      </button>
    ))}
  </ShareNotice>
);

export const ShareForm = ({ artifact, share, savedAt, onSaved }: ShareFormProps): ReactElement => {
  const now = useNow();
  const groupName = useId();
  const [edits, setEdits] = useState<Partial<ShareDraft> | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const create = useCreateShare(artifact.id);
  const patch = usePatchShare(artifact.id, share?.id ?? '');
  const mutation = share === null ? create : patch;

  const draft: ShareDraft = { ...startDraft(share, artifact.latestVersion), ...edits };
  const issues = draftIssues(draft, now);
  const shown = submitted
    ? issues
    : issues.filter(
        (issue) => issue.field === 'emails' && draft.emails.some((email) => !isEmail(email)),
      );
  const issueOf = (field: ShareIssue['field']): ShareIssue | undefined =>
    shown.find((issue) => issue.field === field);
  const change = (next: Partial<ShareDraft>): void => {
    setEdits((held) => ({ ...held, ...next }));
    mutation.reset();
  };
  const patchBody = share === null ? null : patchBodyOf(draft, share, now);
  const dirty = share === null ? edits !== null : patchBody !== null;
  const saving = mutation.isPending;

  const done = (): void => {
    setEdits(null);
    setSubmitted(false);
    onSaved();
  };
  const save = (): void => {
    if (saving) return;
    setSubmitted(true);
    if (issues.length > 0) return;
    if (share === null) {
      create.mutate(createBodyOf(draft, now), { onSuccess: done });
    } else if (patchBody !== null) {
      patch.mutate(patchBody, { onSuccess: done });
    }
  };

  const emailIssue = issueOf('emails');
  const accessIssue = issueOf('access');
  const expiryIssue = issueOf('expiry');
  const locked = share !== null;
  const inShareTime = share === null ? 'Share this artifact' : 'Change sharing';

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      className="flex flex-col gap-4"
    >
      {submitted && issues.length > 0 ? <IssueSummary issues={issues} /> : null}
      {mutation.isError ? (
        <ShareNotice tone="crit" role="alert" lead={`Not saved: ${mutation.error.message}`}>
          Your changes are still here; the link keeps its old settings.{' '}
          <button
            type="button"
            onClick={save}
            className="cursor-pointer border-0 bg-transparent p-0 text-fg underline"
          >
            Try again
          </button>
        </ShareNotice>
      ) : null}
      <h3 className="m-0 mt-1 text-ui font-semibold">{inShareTime}</h3>

      <fieldset className="m-0 min-w-0 border-0 p-0">
        <Legend>Who can open it</Legend>
        <div className="flex flex-col gap-1.5">
          <ChoiceRow
            name={`${groupName}-access`}
            value="public"
            checked={draft.access === 'public'}
            onChoose={() => change({ access: 'public' })}
            disabled={locked}
            warn
            title={
              <>
                <Icon
                  name="globe"
                  size={14}
                  className={draft.access === 'public' ? 'text-warn' : 'text-dim'}
                />
                Anyone with the link
              </>
            }
            description="No sign-in. Whoever gets the link can open it."
          />
          <ChoiceRow
            name={`${groupName}-access`}
            value="email"
            checked={draft.access === 'email'}
            onChoose={() => change({ access: 'email' })}
            disabled={locked}
            title={
              <>
                <Icon
                  name="users"
                  size={14}
                  className={draft.access === 'email' ? 'text-acc' : 'text-dim'}
                />
                Only these emails
              </>
            }
            description="Each person confirms their email with a code."
          />
        </div>
        {accessIssue === undefined ? null : (
          <p
            id={FIELD_IDS.access}
            tabIndex={-1}
            className="mt-1.5 mb-0 flex gap-1.5 text-small text-crit"
          >
            <Icon name="warn" size={13} className="mt-px flex-none" />
            <span>
              <b className="font-semibold">{accessIssue.message}</b>
            </span>
          </p>
        )}
        {locked ? (
          <p className="mt-1.5 mb-0 text-small leading-normal text-dim">
            This can’t change on a link that exists. Revoke it and share again to switch.
          </p>
        ) : null}
        {draft.access === 'email' ? (
          <div className="mt-2.5">
            <label
              htmlFor={FIELD_IDS.emails}
              className="mb-1.5 block text-label font-medium text-fg"
            >
              Email addresses
            </label>
            <ChipInput
              plain
              id={FIELD_IDS.emails}
              values={draft.emails}
              onValuesChange={(emails) => change({ emails })}
              isInvalid={(email) => !isEmail(email)}
              placeholder="Add an email, then Enter"
              aria-describedby={`${FIELD_IDS.emails}-note`}
              className={emailIssue === undefined ? '' : 'ring-crit!'}
            />
            <div id={`${FIELD_IDS.emails}-note`}>
              {emailIssue === undefined ? (
                <p className="mt-1.5 mb-0 text-small leading-normal text-dim">
                  The hub doesn’t send the link: you do. When they open it, they confirm their email
                  with a code.
                </p>
              ) : (
                <p className="mt-1.5 mb-0 flex gap-1.5 text-small leading-normal text-crit">
                  <Icon name="warn" size={13} className="mt-px flex-none" />
                  <span>{emailIssue.message}</span>
                </p>
              )}
            </div>
          </div>
        ) : null}
      </fieldset>

      <fieldset className="m-0 min-w-0 border-0 p-0">
        <Legend>Version shown</Legend>
        <div className="flex flex-col gap-1.5">
          <ChoiceRow
            name={`${groupName}-version`}
            value="latest"
            checked={!draft.pinned}
            onChoose={() => change({ pinned: false })}
            title="Always the latest"
            description={`Viewers see each new version as it is saved. Now v${artifact.latestVersion}.`}
          />
          <ChoiceRow
            name={`${groupName}-version`}
            value="pin"
            checked={draft.pinned}
            onChoose={() => change({ pinned: true })}
            title={
              <>
                <Icon name="pin" size={14} className={draft.pinned ? 'text-acc' : 'text-dim'} />
                Pin to one version
              </>
            }
            description="New versions stay private."
          >
            {draft.pinned ? (
              <div className="mt-2 w-[220px] max-w-full font-mono">
                <Select
                  aria-label="Pinned version"
                  value={String(draft.pinnedVersion)}
                  onValueChange={(value) => change({ pinnedVersion: Number(value) })}
                  options={[...artifact.versions]
                    .sort((a, b) => b.version - a.version)
                    .map((entry) => ({ value: String(entry.version), label: versionLabel(entry) }))}
                />
              </div>
            ) : undefined}
          </ChoiceRow>
        </div>
      </fieldset>

      <fieldset className="m-0 min-w-0 border-0 p-0">
        <Legend>Link expires</Legend>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="w-[150px]">
            <Select
              id={FIELD_IDS.expiry}
              aria-label="Link expires"
              value={draft.expiry}
              onValueChange={(value) => {
                const expiry = value as ExpiryChoice;
                change({ expiry });
              }}
              options={expiryOptions.map((option) => ({ ...option }))}
            />
          </div>
          <ExpiryLine draft={draft} now={now} invalid={expiryIssue !== undefined} />
        </div>
        {draft.expiry === 'date' ? (
          <div className="mt-2 w-[220px] max-w-full">
            <TextInput
              type="datetime-local"
              aria-label="Expiry date and time"
              value={draft.expiryDate}
              aria-invalid={expiryIssue === undefined ? undefined : true}
              onChange={(event) => change({ expiryDate: event.target.value })}
            />
          </div>
        ) : null}
        {expiryIssue === undefined ? null : (
          <p className="mt-1.5 mb-0 flex gap-1.5 text-small text-crit">
            <Icon name="warn" size={13} className="mt-px flex-none" />
            {expiryIssue.message}
          </p>
        )}
      </fieldset>

      <MarksSection />

      <div className="flex flex-wrap items-center gap-2 max-sm:[&_button]:min-h-11">
        <Button
          type="submit"
          aria-busy={saving}
          aria-disabled={saving || (share !== null && !dirty)}
          className="max-sm:flex-1"
        >
          {saving ? (
            <Spinner size={12} label={share === null ? 'Creating link' : 'Saving'} />
          ) : null}
          {saving
            ? share === null
              ? 'Creating link…'
              : 'Saving…'
            : share === null
              ? 'Create link'
              : 'Save changes'}
        </Button>
        {dirty || mutation.isError ? (
          <Button
            variant="ghost"
            onClick={() => {
              setEdits(null);
              setSubmitted(false);
              mutation.reset();
            }}
          >
            Discard
          </Button>
        ) : null}
        {dirty ? (
          <span role="status" className="text-small whitespace-nowrap text-warn">
            Unsaved changes
          </span>
        ) : savedAt === null ? null : (
          <span role="status" className="inline-flex items-center gap-1 text-small text-ok">
            <Icon name="check" size={12} />
            Saved {clockTime(savedAt)}
          </span>
        )}
      </div>
    </form>
  );
};
