import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';

import type { ArtifactShare } from './api';
import { FIELD_IDS } from './fieldIds';
import type { ShareIssue } from './logic/draft';
import { emailsGivenUpOnPublic } from './logic/draft';
import { clockTime } from './logic/expiry';
import { AccessSection, ExpirySection, VersionSection } from './ShareFormSections';
import { MarksSection } from './ShareMarksSection';
import { ShareNotice } from './ShareNotice';
import type { ShareFormState } from './useShareForm';
import type { ShownMark } from './MarkNumbers';
import { useShareForm } from './useShareForm';

export interface ShareArtifact {
  readonly id: string;
  readonly title: string;
  readonly latestVersion: number;
  readonly outsideMarks: number;
  readonly marks: ReadonlyArray<ShownMark>;
  readonly versions: ReadonlyArray<{ readonly version: number; readonly createdAt: string }>;
}

interface ShareFormProps {
  readonly artifact: ShareArtifact;
  readonly share: ArtifactShare | null;
  readonly savedAt: Date | null;
  readonly onSaved: () => void;
}

const IssueSummary = ({ issues }: { readonly issues: ReadonlyArray<ShareIssue> }): ReactElement => (
  <ShareNotice
    tone="crit"
    role="alert"
    lead={`${plural(issues.length, 'thing')} to fix before saving:`}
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

const buttonWords = (creating: boolean, saving: boolean): string => {
  if (creating) return saving ? 'Creating link…' : 'Create link';
  return saving ? 'Saving…' : 'Save changes';
};

const FormStatus = ({
  dirty,
  savedAt,
}: {
  readonly dirty: boolean;
  readonly savedAt: Date | null;
}): ReactElement | null => {
  if (dirty) {
    return (
      <span role="status" className="text-small whitespace-nowrap text-warn">
        Unsaved changes
      </span>
    );
  }
  if (savedAt === null) return null;
  return (
    <span role="status" className="inline-flex items-center gap-1 text-small text-ok">
      <Icon name="check" size={12} />
      Saved {clockTime(savedAt)}
    </span>
  );
};

const FormFooter = ({
  form,
  creating,
  savedAt,
}: {
  readonly form: ShareFormState;
  readonly creating: boolean;
  readonly savedAt: Date | null;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-2 max-sm:[&_button]:min-h-11">
    <Button
      type="submit"
      aria-busy={form.saving}
      aria-disabled={form.saving || (!creating && !form.dirty)}
      className="max-sm:flex-1"
    >
      {form.saving ? <Spinner size={12} label={creating ? 'Creating link' : 'Saving'} /> : null}
      {buttonWords(creating, form.saving)}
    </Button>
    {form.dirty || form.failure !== null ? (
      <Button variant="ghost" onClick={form.discard}>
        Discard
      </Button>
    ) : null}
    <FormStatus dirty={form.dirty} savedAt={savedAt} />
  </div>
);

export const ShareForm = ({ artifact, share, savedAt, onSaved }: ShareFormProps): ReactElement => {
  const form = useShareForm(artifact.id, artifact.latestVersion, share, onSaved);
  const creating = share === null;
  const givenUp = emailsGivenUpOnPublic(form.draft);
  const sectionProps = { draft: form.draft, change: form.change, issueOf: form.issueOf };
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        form.save();
      }}
      className="flex flex-col gap-4"
    >
      {form.submitted && form.issues.length > 0 ? <IssueSummary issues={form.issues} /> : null}
      {form.failure === null ? null : (
        <ShareNotice tone="crit" role="alert" lead={`Not saved: ${form.failure}`}>
          Your changes are still here; the link keeps its old settings.{' '}
          <button
            type="button"
            onClick={form.save}
            className="cursor-pointer border-0 bg-transparent p-0 text-fg underline"
          >
            Try again
          </button>
        </ShareNotice>
      )}
      {givenUp === 0 ? null : (
        <ShareNotice tone="warn" lead="Anyone can open it and add marks.">
          The {plural(givenUp, 'person', 'people')} on the list no longer{' '}
          {givenUp === 1 ? 'needs' : 'need'} to sign in. People who aren’t signed in type a name,
          and it isn’t checked.
        </ShareNotice>
      )}
      <h3 className="m-0 mt-1 text-ui font-semibold">
        {creating ? 'Share this artifact' : 'Change sharing'}
      </h3>
      <AccessSection {...sectionProps} locked={!creating} />
      <VersionSection
        draft={form.draft}
        change={form.change}
        latestVersion={artifact.latestVersion}
        versions={artifact.versions}
      />
      <ExpirySection {...sectionProps} now={form.now} />
      <MarksSection
        draft={form.draft}
        change={form.change}
        savedMarks={share?.marks ?? null}
        outsideMarks={artifact.outsideMarks}
      />
      <FormFooter form={form} creating={creating} savedAt={savedAt} />
    </form>
  );
};
