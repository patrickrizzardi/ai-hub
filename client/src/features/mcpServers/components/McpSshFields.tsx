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

/** The owner's SSH servers to pick from; the hub checks the pick (key, host key, SSH switch) on save. */
const ServerPicker = ({
  value,
  onChange,
  error,
}: {
  readonly value: string;
  readonly onChange: (serverId: string) => void;
  readonly error: string | null;
}): ReactElement => {
  const servers = useServers();
  const rows = servers.data ?? [];
  let hint =
    'The server the MCP service listens on. The hub reaches it over that server’s SSH connection.';
  if (servers.isError) {
    hint = `The servers could not be loaded: ${servers.error.message}`;
  } else if (servers.data !== undefined && rows.length === 0) {
    hint = 'You have no SSH servers yet. Add one in Settings › Toolchains › SSH.';
  }
  return (
    <Field label="SSH server">
      {(controlId) => (
        <>
          <Select
            id={controlId}
            options={rows.map((row) => ({
              value: String(row.id),
              label: row.name,
              note: `${row.sshUser}@${row.host}`,
            }))}
            value={value === '' ? undefined : value}
            placeholder={servers.isPending ? 'Loading servers…' : 'Pick a server'}
            {...(error === null ? {} : { 'aria-invalid': true })}
            aria-describedby={`${controlId}-note`}
            onValueChange={onChange}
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
