import type { ReactElement } from 'react';
import { useId } from 'react';

import { ChipInput } from '@/components/ui/ChipInput';
import { Icon } from '@/components/ui/Icon';
import { Select } from '@/components/ui/Select';
import { TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';

import { ChoiceRow } from './ChoiceRow';
import { FIELD_IDS } from './fieldIds';
import type { ShareDraft, ShareIssue } from './logic/draft';
import { isEmail } from './logic/draft';
import type { ExpiryChoice } from './logic/expiry';
import { clockTime, dayStamp, expiresAtOf, expiryOptions, longStamp } from './logic/expiry';
import { FieldProblem, LaterTag, Legend } from './ShareFormLegend';

export interface FormSectionProps {
  readonly draft: ShareDraft;
  readonly change: (next: Partial<ShareDraft>) => void;
  readonly issueOf: (field: ShareIssue['field']) => ShareIssue | undefined;
}

const iconTone = (on: boolean, tone: 'text-warn' | 'text-acc'): string => (on ? tone : 'text-dim');

export const AccessSection = ({
  draft,
  change,
  issueOf,
  locked,
}: FormSectionProps & { readonly locked: boolean }): ReactElement => {
  const group = useId();
  const accessIssue = issueOf('access');
  const emailIssue = issueOf('emails');
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <Legend>Who can open it</Legend>
      <div className="flex flex-col gap-1.5">
        <ChoiceRow
          name={group}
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
                className={iconTone(draft.access === 'public', 'text-warn')}
              />
              Anyone with the link
            </>
          }
          description="No sign-in. Whoever gets the link can open it."
        />
        <ChoiceRow
          name={group}
          value="email"
          checked={draft.access === 'email'}
          onChoose={() => change({ access: 'email' })}
          disabled={locked}
          title={
            <>
              <Icon
                name="users"
                size={14}
                className={iconTone(draft.access === 'email', 'text-acc')}
              />
              Only these emails
            </>
          }
          description="Each person confirms their email with a code."
        />
      </div>
      {accessIssue === undefined ? null : (
        <FieldProblem id={FIELD_IDS.access}>
          <b className="font-semibold">{accessIssue.message}</b>
        </FieldProblem>
      )}
      {locked ? (
        <p className="mt-1.5 mb-0 text-small leading-normal text-dim">
          This can’t change on a link that exists. Revoke it and share again to switch.
        </p>
      ) : null}
      {draft.access === 'email' ? (
        <div className="mt-2.5">
          <label htmlFor={FIELD_IDS.emails} className="mb-1.5 block text-label font-medium text-fg">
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
              <FieldProblem>{emailIssue.message}</FieldProblem>
            )}
          </div>
        </div>
      ) : null}
    </fieldset>
  );
};

const versionLabel = (entry: { version: number; createdAt: string }): string => {
  const at = new Date(entry.createdAt);
  return `v${entry.version} · ${dayStamp(at)}, ${clockTime(at)}`;
};

export const VersionSection = ({
  draft,
  change,
  latestVersion,
  versions,
}: Pick<FormSectionProps, 'draft' | 'change'> & {
  readonly latestVersion: number;
  readonly versions: ReadonlyArray<{ readonly version: number; readonly createdAt: string }>;
}): ReactElement => {
  const group = useId();
  const options = [...versions]
    .sort((left, right) => right.version - left.version)
    .map((entry) => ({ value: String(entry.version), label: versionLabel(entry) }));
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <Legend>Version shown</Legend>
      <div className="flex flex-col gap-1.5">
        <ChoiceRow
          name={group}
          value="latest"
          checked={!draft.pinned}
          onChoose={() => change({ pinned: false })}
          title="Always the latest"
          description={`Viewers see each new version as it is saved. Now v${latestVersion}.`}
        />
        <ChoiceRow
          name={group}
          value="pin"
          checked={draft.pinned}
          onChoose={() => change({ pinned: true })}
          title={
            <>
              <Icon name="pin" size={14} className={iconTone(draft.pinned, 'text-acc')} />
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
                options={options}
              />
            </div>
          ) : undefined}
        </ChoiceRow>
      </div>
    </fieldset>
  );
};

const expiryText = (draft: ShareDraft, now: number): string => {
  const expiresAt = expiresAtOf(draft.expiry, draft.expiryDate, now);
  if (expiresAt === undefined) return 'Pick a date and time.';
  if (expiresAt === null) return 'Never expires';
  return `Expires ${longStamp(new Date(expiresAt))}`;
};

export const ExpirySection = ({
  draft,
  change,
  issueOf,
  now,
}: FormSectionProps & { readonly now: number }): ReactElement => {
  const expiryIssue = issueOf('expiry');
  const invalid = expiryIssue !== undefined;
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <Legend>Link expires</Legend>
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="w-[150px]">
          <Select
            id={FIELD_IDS.expiry}
            aria-label="Link expires"
            value={draft.expiry}
            onValueChange={(value) => change({ expiry: value as ExpiryChoice })}
            options={expiryOptions.map((option) => ({ ...option }))}
          />
        </div>
        <span
          className={cx(
            'inline-flex items-center gap-1.5 text-small',
            invalid ? 'text-warn' : 'text-prose',
          )}
        >
          <Icon name="clock" size={13} className={invalid ? 'text-warn' : 'text-dim'} />
          {expiryText(draft, now)}
        </span>
      </div>
      {draft.expiry === 'date' ? (
        <div className="mt-2 w-[220px] max-w-full">
          <TextInput
            type="datetime-local"
            aria-label="Expiry date and time"
            value={draft.expiryDate}
            aria-invalid={invalid ? true : undefined}
            onChange={(event) => change({ expiryDate: event.target.value })}
          />
        </div>
      ) : null}
      {expiryIssue === undefined ? null : <FieldProblem>{expiryIssue.message}</FieldProblem>}
    </fieldset>
  );
};

export const MarksSection = (): ReactElement => {
  const group = useId();
  const noop = (): void => undefined;
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <Legend>Marks on the page</Legend>
      <div className="flex flex-wrap gap-1.5">
        <ChoiceRow name={group} value="hidden" checked onChoose={noop} compact title="Hidden" />
        <ChoiceRow
          name={group}
          value="see"
          checked={false}
          onChoose={noop}
          disabled
          later
          compact
          title={
            <>
              Viewers see them
              <LaterTag />
            </>
          }
        />
        <ChoiceRow
          name={group}
          value="add"
          checked={false}
          onChoose={noop}
          disabled
          later
          compact
          title={
            <>
              Viewers add them
              <LaterTag />
            </>
          }
        />
      </div>
      <p className="mt-1.5 mb-0 text-small leading-normal text-dim">
        Your marks never show on a shared page yet. Showing them, and letting viewers mark up, come
        in a later release.
      </p>
    </fieldset>
  );
};
