import type { ReactElement, ReactNode } from 'react';

import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import type { Segment } from '@/components/ui/SegmentedControl';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Switch } from '@/components/ui/Switch';
import { TextArea } from '@/components/ui/TextArea';
import type { McpServerView } from '@shared/validation/McpServer';

import { FieldError, Hint } from '../../secrets/components/dialogParts';
import type { DatabaseDraft, DatabaseProblems, DatabaseRoute } from '../logic/databaseDraft';
import { defaultPortOf } from '../logic/databaseDraft';
import type { KeyWords } from './McpServerFields';
import { KeyFields, TextField } from './McpServerFields';
import type { ServerPickerCopy } from './McpSshFields';
import { ServerPicker } from './McpSshFields';

const routeSegments: ReadonlyArray<Segment<DatabaseRoute>> = [
  { value: 'direct', label: 'Directly' },
  { value: 'bastion', label: 'Through an SSH bastion' },
];

const bastionCopy: ServerPickerCopy = {
  label: 'SSH bastion',
  hint: 'The hub opens an SSH tunnel through this server and connects from there, for a database in a private network such as an AWS VPC.',
  emptyHint: 'You have no SSH servers yet. Add one here, or in Settings › Toolchains › SSH.',
  loadFailedHint: (reason) => `The SSH servers could not be loaded: ${reason}`,
};

const passwordWords = (kind: DatabaseDraft['kind']): KeyWords => ({
  label: 'Password',
  newLabel: 'New password',
  sealed: 'Password set · sealed, never shown again',
  removing: 'The password is removed when you save. The hub then connects with none.',
  replace: 'Replace password',
  remove: 'Remove password',
  keep: 'Keep the password',
  keepCurrent: 'Keep the current password',
  replaceHint: 'Replaces the saved password and clears the last Test.',
  newHint: `${kind === 'redis' ? 'The AUTH password, if the server has one. ' : ''}Once saved it is sealed: it can be replaced or removed, never shown again.`,
  optionalWhenNew: true,
});

const Group = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div role="group" aria-label={title} className="grid gap-3.5 border-t border-line pt-3.5">
    <p className="m-0 text-small font-semibold tracking-[0.01em] text-prose">{title}</p>
    {children}
  </div>
);

const Fielded = ({
  field,
  children,
}: {
  readonly field: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div data-field={field} className="min-w-0">
    {children}
  </div>
);

const databasePlaceholder = (kind: DatabaseDraft['kind']): string => {
  if (kind === 'redis') {
    return '0';
  }
  return kind === 'mysql' ? 'warehouse' : 'orders';
};

interface GroupProps {
  readonly draft: DatabaseDraft;
  readonly problems: DatabaseProblems;
  readonly onChange: (change: Partial<DatabaseDraft>) => void;
}

const RouteGroup = ({
  draft,
  problems,
  onChange,
  onAddServer,
}: GroupProps & {
  readonly onAddServer: () => void;
}): ReactElement => {
  const viaBastion = draft.route === 'bastion';
  return (
    <Group title="How the hub reaches it">
      <div className="grid gap-[7px]">
        <span aria-hidden="true" className="text-label font-medium text-dim">
          Route
        </span>
        <SegmentedControl<DatabaseRoute>
          aria-label="Route"
          framed
          className="max-sm:w-full! max-sm:*:flex-1"
          segments={routeSegments}
          value={draft.route}
          onValueChange={(route) =>
            onChange(route === 'direct' ? { route, bastionServerId: '' } : { route })
          }
        />
      </div>
      {viaBastion ? (
        <Fielded field="bastion">
          <ServerPicker
            value={draft.bastionServerId}
            onChange={(bastionServerId) => onChange({ bastionServerId })}
            error={problems.bastion ?? null}
            copy={bastionCopy}
            onAddServer={onAddServer}
          />
        </Fielded>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)_110px] items-start gap-2.5 max-sm:grid-cols-[minmax(0,1fr)_96px]">
        <Fielded field="host">
          <TextField
            label="Host"
            value={draft.host}
            onChange={(host) => onChange({ host })}
            error={problems.host ?? null}
            placeholder={
              viaBastion ? 'orders-db.abc123.eu-west-1.rds.amazonaws.com' : 'db.example.net'
            }
            hint={
              viaBastion
                ? 'As the bastion sees it, such as an RDS endpoint or a private IP.'
                : 'A name or IP the hub itself can reach.'
            }
          />
        </Fielded>
        <Fielded field="port">
          <TextField
            label="Port"
            value={draft.port}
            onChange={(port) => onChange({ port, portTyped: true })}
            error={problems.port ?? null}
            placeholder={defaultPortOf[draft.kind]}
            hint={null}
          />
        </Fielded>
      </div>
    </Group>
  );
};

const SignInGroup = ({
  draft,
  problems,
  onChange,
  stored,
  passwordProblem,
}: GroupProps & {
  readonly stored: McpServerView | null;
  readonly passwordProblem: string | null;
}): ReactElement => {
  const redis = draft.kind === 'redis';
  return (
    <Group title="Sign-in">
      <Fielded field="databaseName">
        <TextField
          label={redis ? 'DB number' : 'Database'}
          optional
          narrow
          value={draft.databaseName}
          onChange={(databaseName) => onChange({ databaseName })}
          error={problems.databaseName ?? null}
          placeholder={databasePlaceholder(draft.kind)}
          hint={
            redis
              ? '0 to 15. Empty uses the server’s default, 0.'
              : 'Empty uses the server’s default database for this user.'
          }
        />
      </Fielded>
      <Fielded field="username">
        <TextField
          label="Username"
          optional={redis}
          narrow
          value={draft.username}
          onChange={(username) => onChange({ username })}
          error={problems.username ?? null}
          placeholder={redis ? 'default' : 'hub_readonly'}
          hint={
            redis
              ? 'An ACL user. Empty uses the default user.'
              : 'Give agents a user with only the rights their work needs.'
          }
        />
      </Fielded>
      <KeyFields
        server={stored}
        held={stored?.database?.hasPassword === true}
        words={passwordWords(draft.kind)}
        value={draft.password}
        onChange={(password) => onChange({ password })}
        choice={draft.passwordChoice}
        onChoice={(passwordChoice) =>
          onChange(
            passwordChoice === 'keep' ? { passwordChoice, password: '' } : { passwordChoice },
          )
        }
        error={passwordProblem}
      />
    </Group>
  );
};

const EncryptionGroup = ({ draft, problems, onChange }: GroupProps): ReactElement => (
  <Group title="Encryption">
    <Switch
      checked={draft.tls}
      onCheckedChange={(tls) => onChange({ tls })}
      label="Use TLS"
      description={
        draft.tls
          ? 'The connection is encrypted and the server’s certificate is checked.'
          : 'Off: the connection is not encrypted. Turn it on for any database outside your own machine.'
      }
    />
    {draft.tls ? (
      <Fielded field="caPem">
        <Field label="CA certificate" optional>
          {(controlId) => (
            <>
              <TextArea
                id={controlId}
                value={draft.caPem}
                onChange={(event) => onChange({ caPem: event.target.value })}
                minHeight={96}
                maxHeight={320}
                spellCheck={false}
                autoComplete="off"
                placeholder="-----BEGIN CERTIFICATE-----"
                aria-invalid={problems.caPem === undefined ? undefined : true}
                aria-describedby={`${controlId}-note`}
              />
              <FieldError id={`${controlId}-note`} message={problems.caPem ?? null} marked />
              <Hint>
                A public CA certificate in PEM, for a server whose certificate no public authority
                signs, such as the AWS RDS bundle. Empty trusts the usual authorities. It is not a
                secret, so it stays readable here.
              </Hint>
            </>
          )}
        </Field>
      </Fielded>
    ) : null}
  </Group>
);

const LimitsNote = ({ draft }: { readonly draft: DatabaseDraft }): ReactElement => (
  <div className="flex items-start gap-2.5 rounded-control bg-bg px-3 py-2.5 text-small leading-[1.45] text-dim ring-1 ring-line ring-inset">
    <Icon name="info" size={14} className="mt-px flex-none" />
    <span>
      Agents get one tool,{' '}
      <code className="font-mono">mcp__{draft.name === '' ? 'name' : draft.name}__query</code>, that
      runs {draft.kind === 'redis' ? 'one Redis command' : 'one SQL statement'} per call.{' '}
      <b className="font-medium text-prose">
        Every query stops at 60 s. Results are capped at 500 rows or 256 KB
      </b>
      , and a capped result is marked truncated.
    </span>
  </div>
);

export const McpDatabaseFields = ({
  draft,
  stored,
  problems,
  passwordProblem,
  onChange,
  onAddServer,
}: GroupProps & {
  readonly stored: McpServerView | null;
  readonly passwordProblem: string | null;
  readonly onAddServer: () => void;
}): ReactElement => (
  <>
    <RouteGroup draft={draft} problems={problems} onChange={onChange} onAddServer={onAddServer} />
    <SignInGroup
      draft={draft}
      problems={problems}
      onChange={onChange}
      stored={stored}
      passwordProblem={passwordProblem}
    />
    <EncryptionGroup draft={draft} problems={problems} onChange={onChange} />
    <LimitsNote draft={draft} />
  </>
);
