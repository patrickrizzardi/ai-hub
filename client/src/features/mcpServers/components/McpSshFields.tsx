import type { ReactElement } from 'react';

import { Field } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { Segment } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';

import { useServers } from '../../hostAccess/api/queries';
import { FieldError, Hint } from '../../secrets/components/dialogParts';
import type { PlaceChoice } from '../logic/mcpDraft';
import { TextField } from './McpServerFields';

const placeSegments: ReadonlyArray<Segment<PlaceChoice>> = [
  { value: 'hosted', label: 'Hosted (URL)' },
  { value: 'ssh', label: 'Runs on an SSH server' },
];

/** Where the server runs: at an https address, or on one of the owner's SSH servers. */
export const PlaceField = ({
  value,
  onChange,
}: {
  readonly value: PlaceChoice;
  readonly onChange: (place: PlaceChoice) => void;
}): ReactElement => (
  <div className="grid gap-[7px]">
    <span aria-hidden="true" className="text-label font-medium text-dim">
      Where it runs
    </span>
    <SegmentedControl<PlaceChoice>
      aria-label="Where it runs"
      framed
      segments={placeSegments}
      value={value}
      onValueChange={onChange}
    />
  </div>
);

export interface ServerPickerCopy {
  readonly label: string;
  readonly hint: string;
  readonly emptyHint: string;
  readonly loadFailedHint: (reason: string) => string;
}

const placeCopy: ServerPickerCopy = {
  label: 'SSH server',
  hint: 'The server the MCP service listens on. The hub reaches it over that server’s SSH connection.',
  emptyHint: 'You have no SSH servers yet. Add one in Settings › Toolchains › SSH.',
  loadFailedHint: (reason) => `The servers could not be loaded: ${reason}`,
};

const ADD_SERVER_VALUE = 'add-ssh-server';

export const ServerPicker = ({
  value,
  onChange,
  error,
  copy = placeCopy,
  onAddServer,
}: {
  readonly value: string;
  readonly onChange: (serverId: string) => void;
  readonly error: string | null;
  readonly copy?: ServerPickerCopy;
  readonly onAddServer?: () => void;
}): ReactElement => {
  const servers = useServers();
  const rows = servers.data ?? [];
  const { hint: idleHint } = copy;
  let hint = idleHint;
  if (servers.isError) {
    hint = copy.loadFailedHint(servers.error.message);
  } else if (servers.data !== undefined && rows.length === 0) {
    hint = copy.emptyHint;
  }
  const options = rows.map((row) => ({
    value: String(row.id),
    label: row.name,
    note: `${row.sshUser}@${row.host}`,
  }));
  return (
    <Field label={copy.label}>
      {(controlId) => (
        <>
          <Select
            id={controlId}
            options={
              onAddServer === undefined
                ? options
                : [...options, { value: ADD_SERVER_VALUE, label: '+ Add an SSH server…' }]
            }
            value={value === '' ? undefined : value}
            placeholder={servers.isPending ? 'Loading servers…' : 'Pick a server'}
            disabled={servers.isError}
            {...(error === null ? {} : { 'aria-invalid': true })}
            aria-describedby={`${controlId}-note`}
            onValueChange={(picked) => {
              if (picked === ADD_SERVER_VALUE) {
                onAddServer?.();
              } else {
                onChange(picked);
              }
            }}
          />
          <FieldError id={`${controlId}-note`} message={error} marked />
          <Hint>{hint}</Hint>
        </>
      )}
    </Field>
  );
};

/** The place on an SSH server: which server, the port on its loopback and the MCP endpoint's path. */
export const SshFields = ({
  serverId,
  port,
  path,
  onServerId,
  onPort,
  onPath,
  errors,
}: {
  readonly serverId: string;
  readonly port: string;
  readonly path: string;
  readonly onServerId: (serverId: string) => void;
  readonly onPort: (port: string) => void;
  readonly onPath: (path: string) => void;
  readonly errors: {
    readonly server: string | null;
    readonly port: string | null;
    readonly path: string | null;
  };
}): ReactElement => (
  <>
    <ServerPicker value={serverId} onChange={onServerId} error={errors.server} />
    <TextField
      label="Port"
      value={port}
      onChange={onPort}
      error={errors.port}
      placeholder="8000"
      narrow
      hint="The port the service listens on, on that server’s own 127.0.0.1."
    />
    <TextField
      label="Path"
      value={path}
      onChange={onPath}
      error={errors.path}
      placeholder="/mcp"
      narrow
      hint="Starts with “/”, such as /mcp. The service needs no key: it is not open to the network."
    />
  </>
);
