import type { ReactElement, ReactNode } from 'react';
import { useId, useState } from 'react';

import type { ToolchainView } from '@shared/validation/Toolchains';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';
import { useDebounced } from '@/lib/useDebounced';

import { useAddVersion, useVersionCheck } from '../api/queries';
import { catalogText } from '../logic/catalogText';
import { notOnVendorWords, refusalCode, refusalWords } from '../logic/refusals';
import { versionProblem } from '../logic/versions';

const mono = 'font-mono';

const mentionList = (versions: ReadonlyArray<string>): ReactNode =>
  versions.map((version, index) => {
    let gap = '';
    if (index > 0) {
      gap = index === versions.length - 1 ? ' or ' : ', ';
    }
    return (
      <span key={version}>
        {gap}
        <span className={mono}>{version}</span>
      </span>
    );
  });

/** The message with each mention of the typed version set in the mono face, as the field is. */
const withMono = (text: string, version: string): ReactNode => {
  if (version === '') {
    return text;
  }
  return text.split(version).map((part, index) => (
    <span key={index}>
      {index === 0 ? null : <span className={mono}>{version}</span>}
      {part}
    </span>
  ));
};

const Note = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="rounded-control bg-bg px-3 py-2.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
    {children}
  </div>
);

// how long the field must hold still before the version is looked up
const CHECK_DELAY_MS = 400;

/**
 * What the lookup of the typed version says now: still asking, the vendor's answer, or the hub's
 * refusal of the version (outside the toolchain's own form, say), which an add would give too.
 */
type Looked =
  | { readonly state: 'checking' }
  | { readonly state: 'found' | 'notFound' | 'unverified' }
  | { readonly state: 'refused'; readonly error: unknown };

/**
 * The lookup for the typed version: none while the field refuses it (nothing it refuses leaves the
 * browser), `checking` until the field holds still and the hub answers. A lookup that failed on its
 * way, with no refusal from the hub, is no answer about the version: nothing is said and Add stays
 * open, since the add looks it up again.
 */
const useLooked = (toolchain: string, tag: string | null): Looked | null => {
  const asked = useDebounced(tag, CHECK_DELAY_MS);
  const check = useVersionCheck(toolchain, tag === null ? null : asked);
  if (tag === null) {
    return null;
  }
  if (asked !== tag || check.isPending) {
    return { state: 'checking' };
  }
  if (check.isError) {
    return refusalCode(check.error) === null ? null : { state: 'refused', error: check.error };
  }
  return { state: check.data.status };
};

/**
 * The line under the field for the vendor's answer. A version the vendor lacks is the field's
 * error instead, so it shows nothing here.
 */
const LookedLine = ({
  looked,
  vendor,
  name,
  tag,
}: {
  readonly looked: Looked | null;
  readonly vendor: string;
  readonly name: string;
  readonly tag: string;
}): ReactElement | null => {
  if (looked?.state === 'checking') {
    return (
      <span className="text-small leading-[1.4] text-dim">
        Checking {vendor} for {name} <span className={mono}>{tag}</span>…
      </span>
    );
  }
  if (looked?.state === 'found') {
    return (
      <span className="flex items-start gap-1.5 text-small leading-[1.4] text-dim">
        <Icon name="check" size={12} strokeWidth={2.6} className="mt-0.5 text-ok" />
        <span>
          {name} <span className={mono}>{tag}</span> is on {vendor}.
        </span>
      </span>
    );
  }
  if (looked?.state === 'unverified') {
    return (
      <span className="flex items-start gap-1.5 text-small leading-[1.4] text-dim">
        <Icon name="warn" size={12} className="mt-0.5 text-warn" />
        <span>
          Couldn’t reach {vendor} to check {name} <span className={mono}>{tag}</span> right now.
        </span>
      </span>
    );
  }
  return null;
};

/** The field's error for the lookup's answer: a version the vendor lacks, or one the hub refuses. */
const lookedError = (
  looked: Looked | null,
  toolchain: ToolchainView,
  tag: string,
): string | null => {
  if (looked?.state === 'notFound') {
    return notOnVendorWords(toolchain, tag);
  }
  if (looked?.state === 'refused') {
    return refusalWords(looked.error, toolchain, tag);
  }
  return null;
};

/**
 * The note under "Allowed now": nothing is downloaded by an add, and a version saved without the
 * check says it will be checked at first use. None while the field shows an error or is empty.
 */
const AddNote = ({
  unchecked,
  tag,
  vendor,
}: {
  readonly unchecked: boolean;
  readonly tag: string;
  readonly vendor: string;
}): ReactElement =>
  unchecked ? (
    <Note>
      <b className="font-semibold text-fg">It is saved without the check.</b> It is checked the
      first time a project uses it. If {vendor} has no such version, that install fails and you can
      remove {tag} from the list.
    </Note>
  ) : (
    <Note>
      <b className="font-semibold text-fg">Nothing is downloaded now.</b> {tag} is downloaded the
      first time a project uses it, and checked before it is installed.
    </Note>
  );

/**
 * Adds one version to a toolchain's allowed list. What the browser can judge (the form, a repeat,
 * a full list) it refuses at the field; once the field holds still the hub looks the version up at
 * its vendor, which takes up to five seconds, and the dialog says what it found: the vendor lists
 * it, it does not (refused at the field, Add off), or the vendor could not be asked. Add saves the
 * version, and the hub looks it up again: a version the vendor lacks by then is refused at the field
 * and nothing is saved; one the vendor cannot be asked about is saved unchecked and its first
 * install says whether it exists.
 */
export const AddVersionDialog = ({
  toolchain,
  onClose,
}: {
  readonly toolchain: ToolchainView;
  readonly onClose: () => void;
}): ReactElement => {
  const add = useAddVersion(toolchain.toolchain);
  const { name, lookup, vendor, examples, releasesUrl } = catalogText(toolchain);
  const [typed, setTyped] = useState('');
  const [tried, setTried] = useState(false);
  const fieldId = useId();
  const errorId = useId();
  const statusId = useId();
  const hintId = useId();
  const list = toolchain.versions.filter((held) => held.allowed).map((held) => held.version);
  const tag = typed.trim();
  const problem = versionProblem(typed, list, name, examples[0]);
  const looked = useLooked(toolchain.toolchain, problem === null ? tag : null);
  const lookedProblem = lookedError(looked, toolchain, tag);
  const refused = add.isError ? refusalWords(add.error, toolchain, tag) : null;
  const error = refused ?? (tried || tag !== '' ? problem : null) ?? lookedProblem;
  const submit = (): void => {
    setTried(true);
    if (problem === null && lookedProblem === null && !add.isPending) {
      add.mutate(tag, { onSuccess: onClose });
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
      title={`Add a ${name} version`}
      description="Projects can pick any version on this list."
      busy={add.isPending}
      focusFirstField
      footer={
        <>
          <Button
            variant="ghost"
            className="max-sm:min-h-11"
            disabled={add.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            className="max-sm:min-h-11"
            disabled={error !== null || tag === ''}
            aria-disabled={add.isPending || undefined}
            onClick={submit}
          >
            Add version
          </Button>
        </>
      }
    >
      <div className="grid content-start gap-[7px]">
        <div className="flex items-center gap-2.5 text-label leading-none font-medium text-dim">
          <label htmlFor={fieldId}>Version</label>
          {releasesUrl === undefined ? null : (
            <a
              href={releasesUrl}
              target="_blank"
              rel="noreferrer"
              className="ml-auto inline-flex items-center gap-[5px] text-acc no-underline hover:underline"
            >
              See the releases
              <Icon name="external" size={12} />
            </a>
          )}
        </div>
        <TextInput
          id={fieldId}
          value={typed}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={error !== null}
          aria-describedby={[error === null ? null : errorId, statusId, hintId]
            .filter((part) => part !== null)
            .join(' ')}
          className={cx(mono, 'text-ui leading-[1.65]')}
          onChange={(event) => {
            add.reset();
            setTried(false);
            setTyped(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
          }}
        />
        {error === null ? null : (
          <span id={errorId} role="alert" className="text-small leading-[1.4] text-crit">
            {withMono(error, tag)}
          </span>
        )}
        {/* always here, so each answer of the lookup is read as it arrives; empty, it takes back
            the grid's gap */}
        <span id={statusId} role="status" className="empty:-mt-[7px]">
          <LookedLine looked={looked} vendor={vendor} name={name} tag={tag} />
        </span>
        <span id={hintId} className="text-small leading-[1.4] text-dim">
          A version number from {lookup}
          {examples.length === 0 ? null : <>, such as {mentionList(examples)}</>}. Another vendor or
          a download link is refused.
        </span>
      </div>
      <div className="grid content-start gap-[7px]">
        <div className="text-label leading-none font-medium text-dim">Allowed now</div>
        <div className="flex flex-wrap gap-1.5">
          {list.length === 0 ? (
            <span className="text-small leading-[1.4] text-dim">No versions yet.</span>
          ) : (
            list.map((version) => (
              <span
                key={version}
                className="inline-flex items-center rounded-chip bg-surface-2 px-[9px] py-[5px] font-mono text-small leading-none font-medium text-acc-2"
              >
                {version}
              </span>
            ))
          )}
        </div>
      </div>
      {error === null && tag !== '' ? (
        <AddNote unchecked={looked?.state === 'unverified'} tag={tag} vendor={vendor} />
      ) : null}
    </Dialog>
  );
};
