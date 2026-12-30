import { plural } from '@/lib/words';
import type { ReactElement } from 'react';
import { useId, useRef, useState } from 'react';

import type { ToolchainView } from '@shared/validation/Toolchains';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Switch } from '@/components/ui/Switch';
import { useFocusFallback } from '@/lib/focus';

import { useSetEnabled } from '../api/queries';
import { catalogText } from '../logic/catalogText';
import { formatSize } from '../logic/format';
import { refusalWords } from '../logic/refusals';
import { toolchainBytes } from '../logic/summary';
import { AddVersionDialog } from './AddVersionDialog';
import { versionColumns, Refusal, VersionRow } from './VersionRow';

import { cx } from '@/lib/cx';

const VersionTable = ({
  toolchain,
  onRemoved,
}: {
  readonly toolchain: ToolchainView;
  readonly onRemoved: (version: string) => void;
}): ReactElement => (
  <div
    role="table"
    aria-label={`${catalogText(toolchain).name} versions`}
    className="border-t border-line"
  >
    <div
      role="row"
      className={cx(
        'grid h-[30px] items-center px-4 text-meta leading-none font-medium text-dim max-sm:hidden',
        versionColumns,
      )}
    >
      <span role="columnheader">Version</span>
      <span role="columnheader">State</span>
      <span role="columnheader">Disk</span>
      <span role="columnheader">Used by</span>
      <span role="columnheader" className="sr-only">
        Actions
      </span>
    </div>
    {toolchain.versions.map((version) => (
      <VersionRow
        key={version.version}
        toolchain={toolchain}
        version={version}
        onRemoved={onRemoved}
      />
    ))}
  </div>
);

/**
 * One catalog toolchain: its switch, its allowed versions with Add version, and a row for each
 * version with its install state. The switch sends one PATCH; the hub refuses switching off a
 * toolchain projects pick, and that refusal shows under the switch, naming the projects. A version
 * that goes from the list takes focus to Add version, since its row is gone.
 */
export const ToolchainCard = ({
  toolchain,
}: {
  readonly toolchain: ToolchainView;
}): ReactElement => {
  const setEnabled = useSetEnabled(toolchain.toolchain);
  const [adding, setAdding] = useState(false);
  const headingId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const [removed, setRemoved] = useState<string | null>(null);
  const text = catalogText(toolchain);
  const { enabled } = toolchain;
  const allowed = toolchain.versions.filter((version) => version.allowed);
  const bytes = toolchainBytes(toolchain);
  useFocusFallback(
    removed === null || toolchain.versions.some((version) => version.version === removed),
    () => addButton.current,
  );
  return (
    <article
      aria-labelledby={headingId}
      id={`tc-${toolchain.toolchain}`}
      className="overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset"
    >
      <h3 id={headingId} className="sr-only">
        {text.name}
      </h3>
      <div className="px-1.5 pt-1.5 pb-1">
        <Switch
          checked={enabled}
          waiting={setEnabled.isPending}
          onCheckedChange={(next) => {
            setEnabled.mutate(next);
          }}
          label={text.name}
          figure={
            enabled && allowed.length > 0 ? (
              <span className="text-dim">
                <span className="max-sm:hidden">
                  {plural(allowed.length, 'version')}
                  {bytes > 0 ? ' · ' : ''}
                </span>
                {bytes > 0 ? formatSize(bytes) : null}
              </span>
            ) : undefined
          }
          description={enabled ? text.on : text.off}
        />
        {setEnabled.isError ? (
          <div className="px-2.5 pb-2 pl-[50px]">
            <Refusal message={refusalWords(setEnabled.error, toolchain)} />
          </div>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-2.5 border-t border-line px-4 pt-3 pb-2.5">
        <div className="text-label leading-none font-medium text-dim">Allowed versions</div>
        {enabled ? (
          <Button
            ref={addButton}
            variant="secondary"
            size="sm"
            className="max-sm:min-h-11"
            onClick={() => {
              setAdding(true);
            }}
          >
            <Icon name="plus" size={13} />
            Add version
          </Button>
        ) : null}
      </div>
      {enabled && toolchain.versions.length > 0 ? (
        <VersionTable toolchain={toolchain} onRemoved={setRemoved} />
      ) : null}
      {enabled && toolchain.versions.length === 0 ? (
        <div className="px-4 pb-3.5">
          <div className="rounded-control bg-bg px-3 py-2.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
            No versions yet. Add one so projects can pick {text.name}. Nothing is downloaded until a
            project first uses it.
          </div>
        </div>
      ) : null}
      {enabled ? null : (
        <div className="flex flex-wrap gap-1.5 px-4">
          {allowed.map((version) => (
            <span
              key={version.version}
              className="inline-flex items-center rounded-chip bg-surface-2 px-[9px] py-[5px] font-mono text-small leading-none font-medium text-acc-2 opacity-60"
            >
              {version.version}
            </span>
          ))}
        </div>
      )}
      <div className={cx('grid gap-1 px-4 pt-2.5 pb-3.5', enabled && 'border-t border-line')}>
        <span className="text-small leading-[1.4] text-dim">
          {enabled
            ? `Each version is looked up on ${text.lookup} before it is saved. Nothing is downloaded until a project first uses it, and a download whose checksum does not match is not installed.`
            : 'Kept while it is off, and used again when you turn it on.'}
        </span>
      </div>
      {adding ? (
        <AddVersionDialog
          toolchain={toolchain}
          onClose={() => {
            setAdding(false);
          }}
        />
      ) : null}
    </article>
  );
};
