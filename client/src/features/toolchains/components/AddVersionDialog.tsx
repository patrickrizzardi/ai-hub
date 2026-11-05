import type { ReactElement, ReactNode } from 'react';
import { useId, useState } from 'react';

import type { ToolchainView } from '@shared/validation/Toolchains';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';

import { useAddVersion } from '../api/queries';
import { catalogText } from '../logic/catalogText';
import { refusalWords } from '../logic/refusals';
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

/**
 * Adds one version to a toolchain's allowed list. What the browser can judge (the form, a repeat,
 * a full list) it refuses at the field; the hub then looks the version up at its vendor, which
 * takes up to five seconds. A vendor that has no such version is refused and nothing is saved; one
 * that could not be asked saves the version unchecked, and the dialog says so and stays until Done.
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
  // saved, but the vendor could not be asked: the version it was saved as
  const [unchecked, setUnchecked] = useState<string | null>(null);
  const fieldId = useId();
  const errorId = useId();
  const statusId = useId();
  const hintId = useId();
  const list = toolchain.versions.filter((held) => held.allowed).map((held) => held.version);
  const tag = typed.trim();
  // a version added moments ago is on the list, so it must not read as a repeat of itself
  const problem = unchecked === null ? versionProblem(typed, list, name, examples[0]) : null;
  const refused = add.isError ? refusalWords(add.error, toolchain, tag) : null;
  const error = refused ?? (tried || tag !== '' ? problem : null);
  const submit = (): void => {
    setTried(true);
    if (problem === null && !add.isPending && unchecked === null) {
      add.mutate(tag, {
        onSuccess: (answer) => {
          if (answer.checked.verified) {
            onClose();
          } else {
            setUnchecked(answer.checked.version);
          }
        },
      });
    }
  };
  let status: ReactNode = null;
  if (add.isPending) {
    status = (
      <span className="text-small leading-[1.4] text-dim">
        Checking {vendor} for {name} <span className={mono}>{tag}</span>…
      </span>
    );
  } else if (unchecked !== null) {
    status = (
      <span className="flex items-start gap-1.5 text-small leading-[1.4] text-dim">
        <Icon name="warn" size={12} className="mt-0.5 text-warn" />
        <span>
          Couldn’t reach {vendor} to check {name} <span className={mono}>{unchecked}</span> right
          now.
        </span>
      </span>
    );
  }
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
        unchecked === null ? (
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
        ) : (
          <Button className="max-sm:min-h-11" onClick={onClose}>
            Done
          </Button>
        )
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
          readOnly={unchecked !== null}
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
          {status}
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
      {unchecked === null && error === null && tag !== '' ? (
        <Note>
          <b className="font-semibold text-fg">Nothing is downloaded now.</b> {tag} is downloaded
          the first time a project uses it, and checked before it is installed.
        </Note>
      ) : null}
      {unchecked === null ? null : (
        <Note>
          <b className="font-semibold text-fg">It is saved without the check.</b> It is checked the
          first time a project uses it. If {vendor} has no such version, that install fails and you
          can remove {unchecked} from the list.
        </Note>
      )}
    </Dialog>
  );
};
