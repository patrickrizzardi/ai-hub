import type { ReactElement, ReactNode } from 'react';
import { useId, useState } from 'react';

import type { ServiceSettingsView } from '@shared/validation/Services';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';

import { refusalText } from '../../settings/logic/settingsText';
import { useUpdateService } from '../api/queries';
import { catalogText } from '../logic/catalogText';
import { tagProblem, withVersion } from '../logic/versions';

const mono = 'font-mono';

/** A version as the card and the dialog list it: the tag, and Default on the first. */
export const VersionChip = ({
  version,
  isDefault,
  children,
}: {
  readonly version: string;
  readonly isDefault: boolean;
  /** The chip's remove button, where the list can change. */
  readonly children?: ReactNode;
}): ReactElement => (
  <span className="inline-flex items-center gap-1.5 rounded-chip bg-surface-2 px-[9px] py-[5px] font-mono text-small leading-none font-medium text-acc-2">
    {version}
    {isDefault ? (
      <Badge tone="accent" size="sm" className="font-sans">
        Default
      </Badge>
    ) : null}
    {children}
  </span>
);

const mentionList = (tags: ReadonlyArray<string>): ReactNode =>
  tags.map((tag, index) => {
    let gap = '';
    if (index > 0) {
      gap = index === tags.length - 1 ? ' or ' : ', ';
    }
    return (
      <span key={tag}>
        {gap}
        <span className={mono}>{tag}</span>
      </span>
    );
  });

/**
 * Adds one tag of the service's official image to its allowed versions. The tag is checked here
 * first (no other image, no repeat), then sent as the whole new list, newest first, so a newer
 * major becomes the default new attachments get; the hub's refusal shows at the field.
 */
export const AddVersionDialog = ({
  setting,
  onClose,
}: {
  readonly setting: ServiceSettingsView;
  readonly onClose: () => void;
}): ReactElement => {
  const update = useUpdateService();
  const [typed, setTyped] = useState('');
  const [tried, setTried] = useState(false);
  const fieldId = useId();
  const errorId = useId();
  const hintId = useId();
  const list = setting.allowedVersions.value;
  const text = catalogText(setting);
  const example = list[0] ?? text.examples[0] ?? '';
  const problem = tagProblem(typed, list, setting.repository, example);
  const tag = typed.trim();
  const next = problem === null ? withVersion(list, tag) : list;
  const becomesDefault = problem === null && next[0] === tag && list.length > 0;
  let shownError: string | null = null;
  if (update.isError) {
    shownError = refusalText(update.error);
  } else if (tried || (problem !== null && tag !== '')) {
    shownError = problem;
  }
  const add = (): void => {
    setTried(true);
    if (problem === null && !update.isPending) {
      update.mutate(
        { service: setting.service, patch: { allowedVersions: next } },
        { onSuccess: onClose },
      );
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
      title={`Add a ${setting.label} version`}
      description="Projects can attach any version on this list."
      busy={update.isPending}
      footer={
        <>
          <Button variant="ghost" disabled={update.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={shownError !== null || tag === ''}
            aria-disabled={update.isPending}
            onClick={add}
          >
            Add version
          </Button>
        </>
      }
    >
      <div className="grid content-start gap-[7px]">
        <div className="flex items-center gap-2.5 text-label leading-none font-medium text-dim">
          <label htmlFor={fieldId}>Tag</label>
          <a
            href={text.tagsUrl}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex items-center gap-[5px] text-acc no-underline hover:underline"
          >
            See the tags
            <Icon name="external" size={12} />
          </a>
        </div>
        <TextInput
          id={fieldId}
          value={typed}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={shownError !== null}
          aria-describedby={shownError === null ? hintId : `${errorId} ${hintId}`}
          className={cx(mono, 'text-ui leading-[1.65] aria-invalid:ring-crit!')}
          onChange={(event) => {
            update.reset();
            setTyped(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
        />
        {shownError === null ? null : (
          <span id={errorId} role="alert" className="text-small leading-[1.4] text-crit">
            {shownError}
          </span>
        )}
        <span id={hintId} className="text-small leading-[1.4] text-dim">
          A tag of the official <span className={mono}>{setting.repository}</span> image:{' '}
          {mentionList(text.examples)}. Another image or registry, such as{' '}
          <span className={mono}>{text.otherImage}</span>, is refused. It is pulled the first time
          an instance needs it.
        </span>
      </div>
      <div className="grid content-start gap-[7px]">
        <div className="text-label leading-none font-medium text-dim">Allowed now</div>
        <div className="flex flex-wrap gap-1.5">
          {list.map((version, index) => (
            <VersionChip key={version} version={version} isDefault={index === 0} />
          ))}
        </div>
      </div>
      {becomesDefault ? (
        <div className="rounded-control bg-bg px-3 py-2.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
          <b className="font-semibold text-fg">{tag} becomes the default.</b> It is the newest, so
          new attachments get it. Projects already on {list.length === 1 ? list[0] : 'the others'}{' '}
          stay where they are.
        </div>
      ) : null}
    </Dialog>
  );
};
