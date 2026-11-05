import type { ReactElement, ReactNode } from 'react';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';

import type { ServiceInstanceView, ServiceSettingsView } from '@shared/validation/Services';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Switch } from '@/components/ui/Switch';
import { useFocusFallback } from '@/lib/focus';

import { useProjects } from '../../library/api/queries';
import { refusalText } from '../../settings/logic/settingsText';
import { useUpdateService } from '../api/queries';
import { catalogText, imageName, isolationText } from '../logic/catalogText';
import { AddVersionDialog, VersionChip } from './AddVersionDialog';
import type { InstanceUse } from './InstanceTable';
import { InstanceTable } from './InstanceTable';

const mono = 'font-mono';

/** Each project the message names, linked to its Credentials tab, where its attachments are. */
const linkProjects = (
  message: string,
  projects: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): ReactNode => {
  const named = projects
    .filter((project) => project.name !== '' && message.includes(project.name))
    .sort((a, b) => b.name.length - a.name.length);
  if (named.length === 0) {
    return message;
  }
  const escaped = named.map((project) => project.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return message.split(new RegExp(`(${escaped.join('|')})`)).map((part, index) => {
    const project = named.find((one) => one.name === part);
    return project === undefined ? (
      part
    ) : (
      <Link
        key={index}
        to={`/projects/${project.id}/credentials`}
        className="text-acc no-underline hover:text-acc-2"
      >
        {part}
      </Link>
    );
  });
};

const Refusal = ({ message }: { readonly message: string }): ReactElement => {
  const projects = useProjects();
  return (
    <span role="alert" className="text-small leading-[1.4] text-crit">
      {linkProjects(message, projects.data ?? [])}
    </span>
  );
};

/**
 * One catalog service: its switch, its allowed versions with Add version, and its instances. The
 * switch and a version's remove send one PATCH each; the hub refuses switching off a service a
 * project attaches, or removing a version one uses, naming the projects, and that refusal shows
 * under what was pressed.
 */
export const ServiceCard = ({
  setting,
  instances,
  usageOf,
  onAction,
  onWipe,
  busyId,
  errorOf,
}: {
  readonly setting: ServiceSettingsView;
  readonly instances: ReadonlyArray<ServiceInstanceView>;
  readonly usageOf: (instance: ServiceInstanceView) => InstanceUse;
  readonly onAction: (instance: ServiceInstanceView, verb: 'start' | 'stop') => void;
  readonly onWipe: (instance: ServiceInstanceView) => void;
  readonly busyId: number | null;
  readonly errorOf: (instance: ServiceInstanceView) => string | null;
}): ReactElement => {
  const update = useUpdateService();
  const [adding, setAdding] = useState(false);
  const headingId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  // a removed version's chip goes when the hub answers: focus moves to Add version, not the page
  const [removed, setRemoved] = useState<string | null>(null);
  const enabled = setting.enabled.value;
  const versions = setting.allowedVersions.value;
  const image = imageName(setting);
  const refused = update.isError ? refusalText(update.error) : null;
  const switchRefused = refused !== null && update.variables?.patch.enabled !== undefined;
  const count = instances.length;
  const examples = catalogText(setting).examples.slice(0, 2).join(' or ');
  useFocusFallback(removed === null || versions.includes(removed), () => addButton.current);
  return (
    <article
      aria-labelledby={headingId}
      className="overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset"
    >
      <h3 id={headingId} className="sr-only">
        {setting.label}
      </h3>
      <div className="px-1.5 pt-1.5 pb-1">
        <Switch
          checked={enabled}
          waiting={update.isPending}
          onCheckedChange={(next) => {
            update.mutate({ service: setting.service, patch: { enabled: next } });
          }}
          label={setting.label}
          figure={
            <span className="text-dim">
              {count}
              <span className="max-sm:hidden"> {count === 1 ? 'instance' : 'instances'}</span>
            </span>
          }
          description={
            enabled ? (
              <>
                Official <span className={`${mono} [overflow-wrap:anywhere]`}>{image}</span> image ·{' '}
                {isolationText(setting)}
              </>
            ) : (
              "Off: projects can't attach it, and it runs nothing."
            )
          }
        />
        {switchRefused ? (
          <div className="px-2.5 pb-2 pl-[50px]">
            <Refusal message={refused} />
          </div>
        ) : null}
      </div>
      <div className="grid gap-[7px] border-t border-line px-4 pt-3 pb-3.5">
        <div className="text-label leading-none font-medium text-dim">Allowed versions</div>
        <div className="flex flex-wrap items-center gap-1.5">
          {versions.map((version, index) => (
            <VersionChip key={version} version={version} isDefault={index === 0}>
              {enabled ? (
                <button
                  type="button"
                  aria-label={`Remove ${version}`}
                  aria-disabled={update.isPending || undefined}
                  // a 24px target (44px on a phone, reaching back over the label) around the 11px
                  // mark, without growing the chip
                  className="-my-[7px] -mr-[7px] grid size-6 cursor-pointer place-items-center rounded-control border-0 bg-transparent p-0 text-dim hover:text-fg aria-disabled:cursor-not-allowed max-sm:-my-[17px] max-sm:-mr-[17px] max-sm:-ml-[11px] max-sm:size-11"
                  onClick={() => {
                    if (update.isPending) {
                      return;
                    }
                    setRemoved(version);
                    update.mutate({
                      service: setting.service,
                      patch: { allowedVersions: versions.filter((held) => held !== version) },
                    });
                  }}
                >
                  <Icon name="close" size={11} />
                </button>
              ) : null}
            </VersionChip>
          ))}
          {enabled ? (
            <Button
              ref={addButton}
              variant="secondary"
              size="sm"
              className="max-sm:min-h-11"
              onClick={() => {
                update.reset();
                setAdding(true);
              }}
            >
              <Icon name="plus" size={13} />
              Add version
            </Button>
          ) : null}
        </div>
        {refused !== null && !switchRefused ? <Refusal message={refused} /> : null}
        <span className="text-small leading-[1.4] text-dim">
          {enabled ? (
            <>
              Tags of the official{' '}
              <span className={`${mono} [overflow-wrap:anywhere]`}>{setting.repository}</span> image
              only, such as {examples}. New attachments get the newest, {versions[0]}, unless they
              pick another.
            </>
          ) : (
            'Kept while it is off, and used again when you turn it on.'
          )}
        </span>
      </div>
      {count > 0 ? (
        <InstanceTable
          label={setting.label}
          isolation={setting.isolation}
          instances={instances}
          usageOf={usageOf}
          onAction={onAction}
          onWipe={onWipe}
          busyId={busyId}
          errorOf={errorOf}
        />
      ) : null}
      {count === 0 && enabled ? (
        <div className="px-4 pb-4">
          <div className="rounded-control bg-bg px-3 py-2.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
            No instances yet. One is made the first time a project attaches {setting.label}, and it
            starts when a session needs it.
          </div>
        </div>
      ) : null}
      {adding ? (
        <AddVersionDialog
          setting={setting}
          onClose={() => {
            setAdding(false);
          }}
        />
      ) : null}
    </article>
  );
};
