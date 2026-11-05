import type { ReactElement } from 'react';
import { useRef } from 'react';
import { Link } from 'react-router';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';
import { useFocusFallback } from '@/lib/focus';

import {
  useAllAttachments,
  useClearWhenMoved,
  useInstanceAction,
  useServicesView,
} from '../api/queries';
import { instanceSummary } from '../logic/instances';
import { AttachmentFailure } from './AttachmentFailure';
import { InstanceBadge } from './InstanceBadge';

/*
 * The Services group of a project's Credentials tab (docs/mockups/services/ProjectCredentials and
 * ProjectCredentialsPhone): each attachment with its service and version, the variables it gives,
 * its databases, its scope, its instance's state with Start when it is stopped, and Edit; Attach
 * above them; the rule under them. An attachment whose user or databases could not be made shows
 * why and what to do. The rows read the one list of every project's attachments, which the services
 * socket keeps live.
 */

const columns =
  'sm:grid-cols-[minmax(0,1.05fr)_minmax(0,1.15fr)_110px_minmax(0,1.25fr)_auto] sm:items-center sm:gap-x-3';

const settingsLink = 'text-acc no-underline hover:text-acc-2';

/** "DATABASE_URL, DB_HOST and 4 more": the variables an attachment gives, its URL first. */
const variablesLine = (attachment: AttachmentView): { shown: string; more: number } => {
  const names = [...attachment.env]
    .sort((a, b) => Number(b.carries === 'url') - Number(a.carries === 'url'))
    .map(({ envName }) => envName);
  return { shown: names.slice(0, 2).join(', '), more: Math.max(0, names.length - 2) };
};

const DatabasesCell = ({
  attachment,
  projectName,
}: {
  readonly attachment: AttachmentView;
  readonly projectName: string;
}): ReactElement => (
  <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
    {attachment.databases.length === 0 ? (
      <span className="text-small leading-[1.4] text-dim">
        The whole instance is {projectName}’s own
      </span>
    ) : (
      <>
        {attachment.databases.map((name) => (
          <code
            key={name}
            className="rounded-chip bg-surface-2 px-1.5 py-0.5 font-mono text-small text-fg"
          >
            {name}
          </code>
        ))}
        {attachment.scope === 'session' ? (
          <span className="text-small leading-[1.4] text-dim">each suffixed per session</span>
        ) : null}
      </>
    )}
  </span>
);

const AttachmentRow = ({
  attachment,
  projectName,
  onEdit,
}: {
  readonly attachment: AttachmentView;
  readonly projectName: string;
  readonly onEdit: ((attachment: AttachmentView) => void) | undefined;
}): ReactElement => {
  const now = useNow();
  const action = useInstanceAction();
  useClearWhenMoved(action.isError, attachment.instance.state, action.reset);
  const summary = instanceSummary(
    attachment.instance,
    attachment.sessionsUsing.map(({ name }) => name),
    now,
  );
  const { badge } = summary;
  const { shown, more } = variablesLine(attachment);
  const name = `${attachment.label} ${attachment.version}`;
  const startable = summary.action === 'start' && summary.actionEnabled;
  const edit = useRef<HTMLButtonElement>(null);
  // Start goes once the instance is starting: focus moves to Edit beside it, not the page
  useFocusFallback(startable, () => edit.current);
  const failed = attachment.instance.state === 'failed';
  return (
    <li
      aria-label={name}
      className="grid gap-x-3 gap-y-2 border-b border-line px-3.5 py-3 last:border-b-0 max-sm:px-3.5 max-sm:py-3.5"
    >
      {/* a phone stacks the name, the databases, the state, then the variable names */}
      <div className={cx('grid gap-y-2', columns)}>
        <span className="grid min-w-0 gap-1 max-sm:contents">
          <span className="flex items-center justify-between gap-2 max-sm:order-1">
            <b className="text-row leading-[1.3] font-medium">
              {attachment.label}{' '}
              <span className="font-mono font-normal text-acc">{attachment.version}</span>
            </b>
            <Badge
              tone={attachment.scope === 'session' ? 'strong' : 'outline'}
              size="sm"
              className={cx('sm:hidden', attachment.scope === 'project' && 'text-dim!')}
            >
              {attachment.scope === 'session' ? 'Per session' : 'For the project'}
            </Badge>
          </span>
          <span className="font-mono text-meta leading-[1.45] text-dim max-sm:order-4">
            {shown}
            {more > 0 ? <span className="font-sans"> and {more} more</span> : null}
          </span>
        </span>
        <span className="min-w-0 max-sm:order-2">
          <DatabasesCell attachment={attachment} projectName={projectName} />
        </span>
        <span className="max-sm:hidden">
          <Badge
            tone={attachment.scope === 'session' ? 'strong' : 'outline'}
            size="sm"
            className={cx(attachment.scope === 'project' && 'text-dim!')}
          >
            {attachment.scope === 'session' ? 'Per session' : 'For the project'}
          </Badge>
        </span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 max-sm:order-3 sm:grid sm:justify-items-start">
          <InstanceBadge badge={badge} repeated={summary.badgeRepeated} />
          <span
            className={cx(
              'flex items-center gap-[5px] text-small leading-[1.35]',
              summary.lineTone === 'crit' ? 'text-crit' : 'text-dim',
            )}
          >
            {summary.line}
            {failed ? (
              <>
                {' · '}
                <Link
                  to={`/settings/services#service-instance-${attachment.instance.id}`}
                  className={settingsLink}
                >
                  See why
                </Link>
              </>
            ) : null}
          </span>
        </span>
        <span className="flex items-center justify-end gap-1.5 max-sm:order-5 max-sm:mt-1 max-sm:grid max-sm:grid-cols-2">
          {startable ? (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Start ${name}`}
              aria-disabled={action.isPending}
              className="max-sm:min-h-11 max-sm:text-ui"
              onClick={() => {
                if (!action.isPending) {
                  action.mutate({ id: attachment.instance.id, verb: 'start' });
                }
              }}
            >
              <Icon name="play" size={11} />
              Start
            </Button>
          ) : null}
          {onEdit === undefined ? null : (
            <Button
              ref={edit}
              variant="ghost"
              size="sm"
              aria-label={`Edit ${name}`}
              className={cx('max-sm:min-h-11 max-sm:text-ui', !startable && 'max-sm:col-span-2')}
              onClick={() => onEdit(attachment)}
            >
              Edit
            </Button>
          )}
        </span>
      </div>
      <AttachmentFailure attachment={attachment} />
      {action.error === null ? null : (
        <p role="alert" className="m-0 text-small leading-[1.45] text-crit">
          {describeFailure(action.error).message}
        </p>
      )}
    </li>
  );
};

/** The project's attachments, with Attach and the rule under them. */
export const ProjectServices = ({
  projectId,
  projectName,
  onAttach,
  onEdit,
}: {
  readonly projectId: number;
  readonly projectName: string;
  readonly onAttach: () => void;
  readonly onEdit?: (attachment: AttachmentView) => void;
}): ReactElement => {
  const attachments = useAllAttachments();
  const view = useServicesView();
  const own = (attachments.data ?? []).filter((attachment) => attachment.projectId === projectId);
  // said here as well as in the dialog: Attach would open on nothing to pick
  const noneOn =
    view.data !== undefined && view.data.services.every((service) => !service.enabled.value);
  return (
    <div role="group" aria-labelledby="c-services" className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <h3 id="c-services" className="m-0 text-ui leading-[1.3] font-medium text-fg">
          Services
        </h3>
        <span className="text-small leading-[1.4] text-dim">
          Databases and caches the hub runs for {projectName}
        </span>
        <span className="flex-1" />
        {/* a phone puts it on a line of its own, at the left, at its own width */}
        <span className="max-sm:basis-full">
          <Button
            variant="secondary"
            size="sm"
            className="max-sm:min-h-11 max-sm:text-ui"
            onClick={onAttach}
          >
            <Icon name="plus" size={13} />
            Attach
          </Button>
        </span>
      </div>
      {attachments.isError && attachments.data === undefined ? (
        <p role="alert" className="m-0 text-ui text-crit">
          The services could not be loaded: {attachments.error.message}
        </p>
      ) : null}
      {attachments.data === undefined && !attachments.isError ? (
        <Spinner label="Loading the services" />
      ) : null}
      {noneOn ? (
        <p className="m-0 text-small leading-[1.45] text-warn">
          No service is switched on, so there is nothing to attach yet. Switch one on in{' '}
          <Link to="/settings/services" className={settingsLink}>
            Settings › Services
          </Link>
          .
        </p>
      ) : null}
      {attachments.data !== undefined && own.length === 0 ? (
        <p className="m-0 rounded-control bg-panel px-3.5 py-3 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
          No services yet. Attach a database or a cache, and every {projectName} session gets its
          connection details.
        </p>
      ) : null}
      {own.length === 0 ? null : (
        <ul
          aria-label={`${projectName} services`}
          className="m-0 list-none overflow-hidden rounded-control bg-panel p-0 ring-1 ring-line ring-inset"
        >
          {own.map((attachment) => (
            <AttachmentRow
              key={attachment.id}
              attachment={attachment}
              projectName={projectName}
              onEdit={onEdit}
            />
          ))}
        </ul>
      )}
      <p className="m-0 text-small leading-[1.45] text-dim">
        Agents get connection details as environment variables when a session starts. Removing an
        attachment is blocked while a session is using it. Instances are listed in{' '}
        <Link to="/settings/services" className={settingsLink}>
          Settings › Services
        </Link>
        .
      </p>
    </div>
  );
};
