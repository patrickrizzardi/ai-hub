import type { ReactElement, ReactNode } from 'react';
import { useId, useState } from 'react';

import type { ServiceSettingsView, VersionCheck } from '@shared/validation/Services';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';
import { useDebounced } from '@/lib/useDebounced';

import type { ApiError } from '../../library/api/http';
import { refusalText } from '../../settings/logic/settingsText';
import { useUpdateService, useVersionCheck } from '../api/queries';
import { catalogText, imageName } from '../logic/catalogText';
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

// how long the field must hold still before the tag is looked up
const CHECK_DELAY_MS = 400;

/** What the lookup of the typed tag says now: still asking, or the registry's answer. */
type CheckLine = { readonly state: 'checking' } | VersionCheck;

/**
 * The line under the field once a tag passes the field's own checks: the lookup on the image's
 * registry, which the Add button's update makes again. A tag the registry lacks is refused there,
 * so it is an error here (`Missing`); one it could not be asked about is saved unconfirmed.
 */
const CheckStatus = ({
  line,
  image,
}: {
  readonly line: CheckLine;
  readonly image: string;
}): ReactElement | null => {
  if ('state' in line) {
    return (
      <span className="text-small leading-[1.4] text-dim">
        Checking <span className={mono}>{image}</span>…
      </span>
    );
  }
  if (line.status === 'missing') {
    return null;
  }
  return (
    <span className="flex items-start gap-1.5 text-small leading-[1.4] text-dim">
      {line.status === 'exists' ? (
        <>
          <Icon name="check" size={12} strokeWidth={2.6} className="mt-0.5 text-ok" />
          <span>
            <span className={mono}>{image}</span> is on {line.registry}. It is pulled the first time
            an instance needs it.
          </span>
        </>
      ) : (
        'Could not check right now. It is pulled the first time an instance needs it.'
      )}
    </span>
  );
};

/** The lookup's answer that the registry lacks the tag, as the field's error. */
const Missing = ({
  image,
  registry,
  id,
}: {
  readonly image: string;
  readonly registry: string;
  readonly id: string;
}): ReactElement => (
  <span id={id} role="alert" className="text-small leading-[1.4] text-crit">
    <span className={mono}>{image}</span> isn’t on {registry}. Check the tag on the image’s page,
    then try again.
  </span>
);

/**
 * The lookup's line for the typed tag: none while the field refuses it (nothing it refuses leaves
 * the browser) or the update failed, `checking` until the field holds still and the hub answers.
 */
const useCheckLine = (
  setting: ServiceSettingsView,
  tag: string | null,
  registry: string,
): CheckLine | null => {
  const asked = useDebounced(tag, CHECK_DELAY_MS);
  const check = useVersionCheck(setting.service, asked);
  if (tag === null) {
    return null;
  }
  if (asked !== tag || check.isPending) {
    return { state: 'checking' };
  }
  // a lookup that failed on its way is no answer about the tag: Add stays open
  return check.data ?? { status: 'unverified', registry };
};

/**
 * The field's error: the hub's refusal of the update (a tag its registry lacks among them), else the
 * field's own once there is something to judge (a tag typed, or Add pressed on an empty field).
 */
const fieldError = (
  refused: ApiError | null,
  problem: string | null,
  judged: boolean,
): string | null => {
  if (refused !== null) {
    return refusalText(refused);
  }
  return judged ? problem : null;
};

/** The Tag field: its label and the tags link, the input, its error, the lookup's line, the rule. */
const TagField = ({
  setting,
  typed,
  error,
  line,
  onType,
  onLeave,
  onEnter,
}: {
  readonly setting: ServiceSettingsView;
  readonly typed: string;
  readonly error: string | null;
  readonly line: CheckLine | null;
  readonly onType: (value: string) => void;
  readonly onLeave: () => void;
  readonly onEnter: () => void;
}): ReactElement => {
  const fieldId = useId();
  const errorId = useId();
  const missingId = useId();
  const hintId = useId();
  const checkId = useId();
  const text = catalogText(setting);
  const image = `${imageName(setting)}:${typed.trim()}`;
  const missing = line !== null && 'status' in line && line.status === 'missing';
  const described = [
    error === null ? null : errorId,
    missing ? missingId : null,
    line === null || missing ? null : checkId,
    hintId,
  ].filter((part) => part !== null);
  return (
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
        aria-invalid={error !== null || missing}
        aria-describedby={described.join(' ')}
        className={cx(mono, 'text-ui leading-[1.65] aria-invalid:ring-crit!')}
        onChange={(event) => onType(event.target.value)}
        onBlur={onLeave}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onEnter();
          }
        }}
      />
      {error === null ? null : (
        <span id={errorId} role="alert" className="text-small leading-[1.4] text-crit">
          {error}
        </span>
      )}
      {missing ? <Missing image={image} registry={text.registry} id={missingId} /> : null}
      {/* always here, so each answer of the lookup is read as it arrives; empty, it takes back
            the grid's gap */}
      <span id={checkId} role="status" className="empty:-mt-[7px]">
        {line === null ? null : <CheckStatus line={line} image={image} />}
      </span>
      <span id={hintId} className="text-small leading-[1.4] text-dim">
        A tag of the official <span className={mono}>{setting.repository}</span> image on{' '}
        {text.registry}: {mentionList(text.examples)}. Another image or registry, such as{' '}
        <span className={mono}>{text.otherImage}</span>, is refused.
      </span>
    </div>
  );
};

/**
 * Adds one tag of the service's official image to its allowed versions. The tag is checked here
 * first (no other image, no repeat), then looked up on the image's registry once the field holds
 * still, then sent as the whole new list, newest first, so a newer major becomes the default new
 * attachments get; the hub's refusal shows at the field.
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
  // the field's own errors wait, as the lookup does, until it holds still or is left: typing 17.6
  // never says "17 is already on the list" on the way
  const [left, setLeft] = useState(false);
  const settled = useDebounced(typed, CHECK_DELAY_MS) === typed;
  const list = setting.allowedVersions.value;
  const text = catalogText(setting);
  const example = list[0] ?? text.examples[0] ?? '';
  const problem = tagProblem(typed, list, setting.repository, example);
  const tag = typed.trim();
  const next = problem === null ? withVersion(list, tag) : list;
  const becomesDefault = problem === null && next[0] === tag && list.length > 0;
  const checked = useCheckLine(setting, problem === null ? tag : null, text.registry);
  const line = update.isError ? null : checked;
  const missing = line !== null && 'status' in line && line.status === 'missing';
  const shownError = fieldError(update.error, problem, tried || (tag !== '' && (settled || left)));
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
      focusFirstField
      footer={
        <>
          <Button variant="ghost" disabled={update.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={shownError !== null || tag === '' || missing}
            aria-disabled={update.isPending}
            onClick={add}
          >
            Add version
          </Button>
        </>
      }
    >
      <TagField
        setting={setting}
        typed={typed}
        error={shownError}
        line={line}
        onType={(value) => {
          update.reset();
          setLeft(false);
          setTyped(value);
        }}
        onLeave={() => setLeft(true)}
        onEnter={add}
      />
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
